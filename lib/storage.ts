import "server-only";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const BUCKET = "study-materials";
const globalForStorage = globalThis as typeof globalThis & { learnsphereBucketReady?: Promise<void> };

function supabaseConfig() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  return url && key ? { url, key } : null;
}

async function ensureSupabaseBucket(url: string, key: string) {
  if (!globalForStorage.learnsphereBucketReady) {
    globalForStorage.learnsphereBucketReady = (async () => {
      const check = await fetch(`${url}/storage/v1/bucket/${BUCKET}`, {
        headers: { Authorization: `Bearer ${key}`, apikey: key },
      });
      if (check.ok) return;
      await fetch(`${url}/storage/v1/bucket`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          apikey: key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: BUCKET,
          name: BUCKET,
          public: false,
          file_size_limit: 15 * 1024 * 1024,
          allowed_mime_types: ["application/pdf", "text/plain"],
        }),
      });
    })().catch((err) => {
      globalForStorage.learnsphereBucketReady = undefined;
      throw err;
    });
  }
  await globalForStorage.learnsphereBucketReady;
}

export async function saveUploadedFile(
  userId: string,
  docId: string,
  ext: ".pdf" | ".txt",
  bytes: Buffer,
): Promise<string> {
  const supa = supabaseConfig();
  if (supa) {
    await ensureSupabaseBucket(supa.url, supa.key);
    const objectPath = `${userId}/${docId}${ext}`;
    const response = await fetch(`${supa.url}/storage/v1/object/${BUCKET}/${objectPath}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${supa.key}`,
        apikey: supa.key,
        "Content-Type": ext === ".pdf" ? "application/pdf" : "text/plain; charset=utf-8",
        "x-upsert": "true",
      },
      body: new Uint8Array(bytes),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`Could not store uploaded document (${response.status}): ${detail}`);
    }
    return `supabase:${objectPath}`;
  }

  if (process.env.VERCEL === "1") {
    return `inline:${userId}/${docId}${ext}`;
  }

  const uploads = path.join(process.cwd(), "data", "uploads", userId);
  await mkdir(uploads, { recursive: true });
  const target = path.join(uploads, `${docId}${ext}`);
  await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
  return target;
}

export async function deleteUploadedFile(userId: string, storagePath: string): Promise<void> {
  if (!storagePath || storagePath.startsWith("inline:")) return;

  if (storagePath.startsWith("supabase:")) {
    const supa = supabaseConfig();
    if (!supa) return;
    const objectPath = storagePath.slice("supabase:".length);
    await fetch(`${supa.url}/storage/v1/object/${BUCKET}/${objectPath}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${supa.key}`, apikey: supa.key },
    }).catch(() => {});
    return;
  }

  const base = path.resolve(process.cwd(), "data", "uploads", userId) + path.sep;
  const target = path.resolve(storagePath);
  if (target.startsWith(base)) {
    await rm(target, { force: true }).catch(() => {});
  }
}
