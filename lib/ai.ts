import "server-only";

export interface AIProviderAdapter {
  generateText(system: string, prompt: string, options?: { format?: "json"; maxTokens?: number }): Promise<string>;
  embedTexts(texts: string[]): Promise<EmbeddingResult>;
  status(): Promise<AIStatus>;
}

export type AIStatus = {
  provider: "ollama" | "gemini" | "openai" | "cloud";
  mode: "local" | "cloud";
  reachable: boolean;
  chatModel: string;
  chatModelAvailable: boolean;
  embeddingModel: string;
  embeddingModelAvailable: boolean;
  installedModels: string[];
  modelDigests: Record<string, string>;
  message: string | null;
};

export type EmbeddingResult = { embeddings: number[][]; modelIdentity: string };

export class AIConfigurationError extends Error {}
export class AIRequestError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

const defaultOllamaChatModel = "qwen2.5:7b";
const defaultOllamaEmbeddingModel = "qwen3-embedding:0.6b";
const defaultOllamaBaseUrl = "http://localhost:11434";
const defaultChatTimeoutMs = 300_000;
const defaultEmbeddingTimeoutMs = 300_000;

function timeoutSetting(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 10_000 && parsed <= 600_000 ? parsed : fallback;
}

function normalizedTag(value: string) {
  return value.includes(":") ? value : `${value}:latest`;
}

function installedModel(models: Array<{ name?: string; model?: string; digest?: string }>, wanted: string) {
  return models.find((item) => normalizedTag(item.name || item.model || "") === normalizedTag(wanted));
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  operation: string,
  connectErrorMessage: string,
) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
        redirect: "error",
      });
      if ((response.status >= 500 || response.status === 429) && attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (attempt === 0 && !(error instanceof Error && error.name === "TimeoutError")) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        continue;
      }
      break;
    }
  }
  if (lastError instanceof Error && lastError.name === "TimeoutError") {
    throw new AIRequestError(`${operation} timed out after ${Math.round(timeoutMs / 1000)} seconds. Please retry.`, 504);
  }
  throw new AIRequestError(connectErrorMessage, 503);
}

async function readError(response: Response) {
  const data = await response.json().catch(() => ({})) as { error?: string | { message?: string } };
  if (typeof data.error === "string") return data.error;
  if (data.error && typeof data.error.message === "string") return data.error.message;
  return "";
}

class OllamaProvider implements AIProviderAdapter {
  private config() {
    const baseUrl = (process.env.OLLAMA_BASE_URL || defaultOllamaBaseUrl).trim().replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new AIConfigurationError("OLLAMA_BASE_URL must be a valid URL, such as http://localhost:11434.");
    }
    const allowRemote = process.env.OLLAMA_ALLOW_REMOTE === "true";
    const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
    if (!allowRemote && (parsed.protocol !== "http:" || !localHosts.has(parsed.hostname.toLowerCase()) || parsed.username || parsed.password)) {
      throw new AIConfigurationError("Ollama inference is restricted to this computer. Set OLLAMA_BASE_URL to http://localhost:11434 or enable a cloud AI key.");
    }
    const chatModel = (process.env.OLLAMA_CHAT_MODEL || defaultOllamaChatModel).trim();
    const embeddingModel = (process.env.OLLAMA_EMBEDDING_MODEL || defaultOllamaEmbeddingModel).trim();
    if (!chatModel || !embeddingModel) {
      throw new AIConfigurationError("OLLAMA_CHAT_MODEL and OLLAMA_EMBEDDING_MODEL must be set.");
    }
    return {
      baseUrl,
      chatModel,
      embeddingModel,
      chatTimeoutMs: timeoutSetting(process.env.OLLAMA_CHAT_TIMEOUT_MS, defaultChatTimeoutMs),
      embeddingTimeoutMs: timeoutSetting(process.env.OLLAMA_EMBEDDING_TIMEOUT_MS, defaultEmbeddingTimeoutMs),
    };
  }

  async status(): Promise<AIStatus> {
    let settings: ReturnType<OllamaProvider["config"]>;
    try {
      settings = this.config();
    } catch (error) {
      return {
        provider: "ollama",
        mode: "local",
        reachable: false,
        chatModel: defaultOllamaChatModel,
        chatModelAvailable: false,
        embeddingModel: defaultOllamaEmbeddingModel,
        embeddingModelAvailable: false,
        installedModels: [],
        modelDigests: {},
        message: error instanceof Error ? error.message : "Ollama configuration is invalid.",
      };
    }
    try {
      const response = await fetchWithRetry(
        `${settings.baseUrl}/api/tags`,
        { method: "GET" },
        5000,
        "Ollama availability check",
        "Cannot connect to Ollama. Start the Ollama app on this computer, then retry.",
      );
      if (!response.ok) {
        return {
          provider: "ollama",
          mode: "local",
          reachable: false,
          chatModel: settings.chatModel,
          chatModelAvailable: false,
          embeddingModel: settings.embeddingModel,
          embeddingModelAvailable: false,
          installedModels: [],
          modelDigests: {},
          message: `Ollama returned HTTP ${response.status}. Restart the Ollama app and try again.`,
        };
      }
      const data = await response.json() as { models?: Array<{ name?: string; model?: string; digest?: string }> };
      const models = Array.isArray(data.models) ? data.models : [];
      return {
        provider: "ollama",
        mode: "local",
        reachable: true,
        chatModel: settings.chatModel,
        chatModelAvailable: Boolean(installedModel(models, settings.chatModel)),
        embeddingModel: settings.embeddingModel,
        embeddingModelAvailable: Boolean(installedModel(models, settings.embeddingModel)),
        installedModels: models.map((model) => model.name || model.model || "").filter(Boolean),
        modelDigests: Object.fromEntries(
          models.filter((model) => model.digest).map((model) => [normalizedTag(model.name || model.model || ""), model.digest!]),
        ),
        message: null,
      };
    } catch (error) {
      return {
        provider: "ollama",
        mode: "local",
        reachable: false,
        chatModel: settings.chatModel,
        chatModelAvailable: false,
        embeddingModel: settings.embeddingModel,
        embeddingModelAvailable: false,
        installedModels: [],
        modelDigests: {},
        message: error instanceof Error ? error.message : "Cannot connect to Ollama.",
      };
    }
  }

  private async requireModel(kind: "chat" | "embedding") {
    const current = await this.status();
    if (!current.reachable) throw new AIRequestError(current.message || "Cannot connect to Ollama. Start Ollama and retry.", 503);
    const available = kind === "chat" ? current.chatModelAvailable : current.embeddingModelAvailable;
    const model = kind === "chat" ? current.chatModel : current.embeddingModel;
    if (!available) throw new AIRequestError(`Ollama model “${model}” is not installed. Run: ollama pull ${model}`, 424);
    const settings = this.config();
    return { baseUrl: settings.baseUrl, model, timeoutMs: kind === "chat" ? settings.chatTimeoutMs : settings.embeddingTimeoutMs };
  }

  async generateText(system: string, prompt: string, options: { format?: "json"; maxTokens?: number } = {}) {
    const { baseUrl, model, timeoutMs } = await this.requireModel("chat");
    const response = await fetchWithRetry(
      `${baseUrl}/api/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
          keep_alive: "15m",
          ...(options.format ? { format: options.format } : {}),
          options: { temperature: 0.35, ...(options.maxTokens ? { num_predict: options.maxTokens } : {}) },
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
        }),
      },
      timeoutMs,
      `Ollama chat model ${model}`,
      "Cannot connect to Ollama. Start the Ollama app on this computer, then retry.",
    );
    if (!response.ok) {
      const details = await readError(response);
      if (response.status === 404 || /model.+not found/i.test(details)) {
        throw new AIRequestError(`Ollama model “${model}” is not installed. Run: ollama pull ${model}`, 424);
      }
      throw new AIRequestError(`Ollama chat request failed (HTTP ${response.status}). ${details || "Retry the request."}`, response.status >= 400 && response.status < 500 ? response.status : 502);
    }
    const data = await response.json() as { message?: { content?: string } };
    const output = data.message?.content?.trim();
    if (!output) throw new AIRequestError("Ollama returned an empty response. Please retry.");
    return output;
  }

  async embedTexts(texts: string[]): Promise<EmbeddingResult> {
    if (!texts.length) return { embeddings: [], modelIdentity: "" };
    const { baseUrl, model, timeoutMs } = await this.requireModel("embedding");
    const modelStatus = await this.status();
    const modelIdentity = `${normalizedTag(model)}@${modelStatus.modelDigests[normalizedTag(model)] || normalizedTag(model)}`;
    const embeddings: number[][] = [];
    let dimension = 0;
    for (let offset = 0; offset < texts.length; offset += 16) {
      const response = await fetchWithRetry(
        `${baseUrl}/api/embed`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, input: texts.slice(offset, offset + 16), truncate: true, keep_alive: "15m" }),
        },
        timeoutMs,
        `Ollama embedding model ${model}`,
        "Cannot connect to Ollama. Start the Ollama app on this computer, then retry.",
      );
      if (!response.ok) {
        const details = await readError(response);
        throw new AIRequestError(`Ollama embedding request failed (HTTP ${response.status}). ${details || "Retry the request."}`, response.status >= 400 && response.status < 500 ? response.status : 502);
      }
      const data = await response.json() as { embeddings?: number[][] };
      if (!Array.isArray(data.embeddings) || data.embeddings.length !== Math.min(16, texts.length - offset)) {
        throw new AIRequestError("Ollama returned invalid embeddings. Check the embedding model and retry.");
      }
      const batchDimension = data.embeddings[0]?.length || 0;
      if (!batchDimension || data.embeddings.some((v) => v.length !== batchDimension) || (dimension && dimension !== batchDimension)) {
        throw new AIRequestError("Ollama returned vectors with incompatible dimensions.");
      }
      dimension = batchDimension;
      embeddings.push(...data.embeddings);
    }
    return { embeddings, modelIdentity };
  }
}

class GeminiProvider implements AIProviderAdapter {
  private settings() {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    const chatModel = (process.env.GEMINI_CHAT_MODEL || process.env.AI_CHAT_MODEL || "gemini-2.5-flash").trim();
    const embeddingModel = (process.env.GEMINI_EMBEDDING_MODEL || process.env.AI_EMBEDDING_MODEL || "gemini-embedding-001").trim();
    if (!apiKey) throw new AIConfigurationError("GEMINI_API_KEY is not configured.");
    return { apiKey, chatModel, embeddingModel };
  }

  async status(): Promise<AIStatus> {
    const chatModel = (process.env.GEMINI_CHAT_MODEL || process.env.AI_CHAT_MODEL || "gemini-2.5-flash").trim();
    const embeddingModel = (process.env.GEMINI_EMBEDDING_MODEL || process.env.AI_EMBEDDING_MODEL || "gemini-embedding-001").trim();
    const hasKey = Boolean((process.env.GEMINI_API_KEY || "").trim());
    return {
      provider: "gemini",
      mode: "cloud",
      reachable: hasKey,
      chatModel,
      chatModelAvailable: hasKey,
      embeddingModel,
      embeddingModelAvailable: hasKey,
      installedModels: hasKey ? [chatModel, embeddingModel] : [],
      modelDigests: {},
      message: hasKey ? null : "Set GEMINI_API_KEY in environment variables to enable AI tutoring, quiz generation, and embeddings.",
    };
  }

  async generateText(system: string, prompt: string, options: { format?: "json"; maxTokens?: number } = {}) {
    const { apiKey, chatModel } = this.settings();
    const response = await fetchWithRetry(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chatModel)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.35,
            ...(options.maxTokens ? { maxOutputTokens: options.maxTokens } : {}),
            ...(options.format === "json" ? { responseMimeType: "application/json" } : {}),
          },
        }),
      },
      90_000,
      `Gemini model ${chatModel}`,
      "Could not reach Google Gemini API. Check network connectivity and GEMINI_API_KEY.",
    );
    if (!response.ok) {
      const details = await readError(response);
      throw new AIRequestError(`Gemini request failed (HTTP ${response.status}). ${details || "Check GEMINI_API_KEY and quota."}`, response.status >= 400 && response.status < 500 ? response.status : 502);
    }
    const data = await response.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const output = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim();
    if (!output) throw new AIRequestError("Gemini returned an empty response. Please retry.");
    return output;
  }

  async embedTexts(texts: string[]): Promise<EmbeddingResult> {
    if (!texts.length) return { embeddings: [], modelIdentity: "" };
    const { apiKey, embeddingModel } = this.settings();
    const modelIdentity = `gemini:${embeddingModel}@1024`;
    const embeddings: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += 16) {
      const batch = texts.slice(offset, offset + 16);
      const response = await fetchWithRetry(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(embeddingModel)}:batchEmbedContents`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            requests: batch.map((text) => ({
              model: `models/${embeddingModel}`,
              content: { parts: [{ text }] },
              outputDimensionality: 1024,
            })),
          }),
        },
        60_000,
        `Gemini embedding model ${embeddingModel}`,
        "Could not reach Google Gemini embedding API.",
      );
      if (!response.ok) {
        const details = await readError(response);
        throw new AIRequestError(`Gemini embedding failed (HTTP ${response.status}). ${details || "Check GEMINI_API_KEY."}`, response.status >= 400 && response.status < 500 ? response.status : 502);
      }
      const data = await response.json() as { embeddings?: Array<{ values?: number[] }> };
      const vectors = data.embeddings?.map((item) => item.values || []) || [];
      if (vectors.length !== batch.length || vectors.some((v) => !v.length)) {
        throw new AIRequestError("Gemini returned invalid embedding vectors.");
      }
      embeddings.push(...vectors);
    }
    return { embeddings, modelIdentity };
  }
}

class OpenAICompatibleProvider implements AIProviderAdapter {
  private settings() {
    const apiKey = (process.env.AI_API_KEY || process.env.OPENAI_API_KEY || "").trim();
    const baseUrl = (process.env.AI_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").trim().replace(/\/+$/, "");
    const chatModel = (process.env.AI_CHAT_MODEL || process.env.OPENAI_CHAT_MODEL || "gpt-4o-mini").trim();
    const embeddingModel = (process.env.AI_EMBEDDING_MODEL || process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small").trim();
    if (!apiKey) throw new AIConfigurationError("AI_API_KEY or OPENAI_API_KEY is not configured.");
    return { apiKey, baseUrl, chatModel, embeddingModel };
  }

  async status(): Promise<AIStatus> {
    const chatModel = (process.env.AI_CHAT_MODEL || process.env.OPENAI_CHAT_MODEL || "gpt-4o-mini").trim();
    const embeddingModel = (process.env.AI_EMBEDDING_MODEL || process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small").trim();
    const hasKey = Boolean((process.env.AI_API_KEY || process.env.OPENAI_API_KEY || "").trim());
    return {
      provider: "openai",
      mode: "cloud",
      reachable: hasKey,
      chatModel,
      chatModelAvailable: hasKey,
      embeddingModel,
      embeddingModelAvailable: hasKey,
      installedModels: hasKey ? [chatModel, embeddingModel] : [],
      modelDigests: {},
      message: hasKey ? null : "Set AI_API_KEY (or OPENAI_API_KEY) in environment variables to enable cloud AI.",
    };
  }

  async generateText(system: string, prompt: string, options: { format?: "json"; maxTokens?: number } = {}) {
    const { apiKey, baseUrl, chatModel } = this.settings();
    const response = await fetchWithRetry(
      `${baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: chatModel,
          temperature: 0.35,
          ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
          ...(options.format === "json" ? { response_format: { type: "json_object" } } : {}),
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
        }),
      },
      90_000,
      `Cloud AI model ${chatModel}`,
      "Could not reach the configured AI API endpoint.",
    );
    if (!response.ok) {
      const details = await readError(response);
      throw new AIRequestError(`AI request failed (HTTP ${response.status}). ${details || "Check your API key and model name."}`, response.status >= 400 && response.status < 500 ? response.status : 502);
    }
    const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const output = data.choices?.[0]?.message?.content?.trim();
    if (!output) throw new AIRequestError("AI provider returned an empty response. Please retry.");
    return output;
  }

  async embedTexts(texts: string[]): Promise<EmbeddingResult> {
    if (!texts.length) return { embeddings: [], modelIdentity: "" };
    const { apiKey, baseUrl, embeddingModel } = this.settings();
    const modelIdentity = `openai:${embeddingModel}`;
    const embeddings: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += 16) {
      const batch = texts.slice(offset, offset + 16);
      const response = await fetchWithRetry(
        `${baseUrl}/embeddings`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ model: embeddingModel, input: batch }),
        },
        60_000,
        `Embedding model ${embeddingModel}`,
        "Could not reach the configured embeddings endpoint.",
      );
      if (!response.ok) {
        const details = await readError(response);
        throw new AIRequestError(`Embedding request failed (HTTP ${response.status}). ${details || "Ensure the configured provider supports /embeddings."}`, response.status >= 400 && response.status < 500 ? response.status : 502);
      }
      const data = await response.json() as { data?: Array<{ embedding?: number[] }> };
      const vectors = data.data?.map((item) => item.embedding || []) || [];
      if (vectors.length !== batch.length || vectors.some((v) => !v.length)) {
        throw new AIRequestError("AI provider returned invalid embeddings.");
      }
      embeddings.push(...vectors);
    }
    return { embeddings, modelIdentity };
  }
}

class CloudUnconfiguredProvider implements AIProviderAdapter {
  async status(): Promise<AIStatus> {
    return {
      provider: "cloud",
      mode: "cloud",
      reachable: false,
      chatModel: "gemini-2.5-flash",
      chatModelAvailable: false,
      embeddingModel: "gemini-embedding-001",
      embeddingModelAvailable: false,
      installedModels: [],
      modelDigests: {},
      message: "Add GEMINI_API_KEY or AI_API_KEY in your deployment environment variables to enable AI tutoring, topic extraction, and quizzes.",
    };
  }
  async generateText(): Promise<string> {
    throw new AIConfigurationError("Cloud AI is not configured yet. Add GEMINI_API_KEY or AI_API_KEY in your deployment environment variables.");
  }
  async embedTexts(): Promise<EmbeddingResult> {
    throw new AIConfigurationError("Cloud AI embeddings are not configured yet. Add GEMINI_API_KEY or AI_API_KEY in your deployment environment variables.");
  }
}

function resolveProvider(): AIProviderAdapter {
  const mode = (process.env.AI_PROVIDER || "auto").trim().toLowerCase();
  const hasGemini = Boolean((process.env.GEMINI_API_KEY || "").trim());
  const hasOpenAi = Boolean((process.env.AI_API_KEY || process.env.OPENAI_API_KEY || "").trim());

  if (mode === "gemini" || (mode === "auto" && hasGemini)) return new GeminiProvider();
  if (mode === "openai" || (mode === "auto" && hasOpenAi)) return new OpenAICompatibleProvider();
  if (mode === "ollama") return new OllamaProvider();
  if (process.env.VERCEL === "1" && !process.env.OLLAMA_BASE_URL) {
    return new CloudUnconfiguredProvider();
  }
  return new OllamaProvider();
}

export const getAIStatus = () => resolveProvider().status();
export const generateText = (system: string, prompt: string, options?: { format?: "json"; maxTokens?: number }) =>
  resolveProvider().generateText(system, prompt, options);
export const embedTexts = (texts: string[]) => resolveProvider().embedTexts(texts);

export function aiErrorStatus(error: unknown) {
  if (error instanceof AIConfigurationError) return 503;
  if (error instanceof AIRequestError) return error.status;
  return 500;
}
