<div align="center">

# ✨ LearnSphere AI — Syllabus to Study

**Turn any course syllabus into an actionable study plan, a citation-grounded AI tutor, adaptive quizzes, and real mastery analytics — in English & বাংলা.**

<p>
  <img src="https://img.shields.io/badge/Next.js-15-000000?style=for-the-badge&logo=nextdotjs&logoColor=white" alt="Next.js 15" />
  <img src="https://img.shields.io/badge/React-19-149ECA?style=for-the-badge&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Database-PostgreSQL%20%7C%20SQLite-336791?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL and SQLite" />
  <img src="https://img.shields.io/badge/AI-Gemini%20%7C%20OpenAI%20%7C%20Ollama-8E75B2?style=for-the-badge&logo=googlegemini&logoColor=white" alt="AI Providers" />
  <img src="https://img.shields.io/badge/Bilingual-English%20%26%20বাংলা-0F766E?style=for-the-badge" alt="English and Bangla" />
</p>

<p>
  <a href="#-features">Features</a> •
  <a href="#%EF%B8%8F-architecture">Architecture</a> •
  <a href="#-quick-start-local">Local Setup</a> •
  <a href="#%EF%B8%8F-cloud-deployment-vercel--supabase">Cloud Deploy</a> •
  <a href="#-environment-variables">Configuration</a> •
  <a href="#-validation--testing">Testing</a>
</p>

</div>

---

## 🌟 Overview

**LearnSphere AI** helps students go from raw course documents to exam readiness without guesswork:

1. **Upload your syllabus or notes** (`.pdf` or `.txt`) — text is extracted with page numbers and headings become editable course topics.
2. **Build a realistic, capacity-checked study plan** — set your exam date, daily study budget, preferred weekdays, and break days. Preview before saving, and never lose completed tasks on replanning.
3. **Ask a source-grounded AI tutor** — retrieve the most relevant course passages using semantic vector search and get explanations in **English** or **বাংলা** with `[S1]` / `[S2]` page citations.
4. **Practice & track real mastery** — generate course-grounded MCQs, score attempts on the server, and adapt your schedule automatically when a topic needs review.

---

## ✨ Features

| Area | Capabilities |
| :--- | :--- |
| **Course & Material Hub** | Create courses, upload selectable-text PDFs (up to 15 MB / 100 pages) or UTF-8 TXT notes, extract headings locally, or extract structured topics with AI. |
| **Workload-Checked Planner** | Generates daily schedules across available weekdays up to the exam date, enforces per-day minute caps, preserves completed tasks, and supports break days. |
| **RAG AI Tutor** | Per-user & per-course scoped semantic retrieval (`cosine similarity`) with model-digest vector tracking, conversation memory, and verifiable page-level citations. |
| **Quiz Center & Mastery** | AI-generated source-grounded MCQs with explanations, server-side grading, and evidence-gated mastery (`Mastered ≥ 80%`, `Developing ≥ 60%`, `Needs Review < 60%` across ≥ 5 answers & ≥ 2 attempts). |
| **Adaptive Study Coach** | Detects weak topics from saved quiz attempts and inserts targeted, capacity-checked `adaptive_revision` sessions with personalized coaching advice. |
| **Bilingual & Accessible UI** | Instant **English / বাংলা** switching, **Dark / Light** themes, responsive desktop sidebar & mobile navigation, and real-time AI health banner. |
| **Dual Runtime Ready** | Runs **100% locally** (`SQLite` + `Ollama` — zero API keys needed) OR **live in the cloud** (`PostgreSQL / Supabase` + `Supabase Storage` + `Gemini / OpenAI-compatible AI`). |

---

## 🏗️ Architecture

```mermaid
flowchart LR
    U["Student Browser<br/>Next.js App Router (EN / বাংলা)"] --> API["Next.js Route Handlers<br/>Auth · Courses · Planner · Tutor · Quizzes"]

    API --> AUTH["Custom Auth & Sessions<br/>scrypt + HttpOnly Cookies"]
    API --> RAG["Semantic Retrieval<br/>Course-Scoped Vector Search"]
    API --> PLAN["Deterministic Planner<br/>Daily Capacity Validation"]

    API --> DB{"Database Adapter<br/>lib/db.ts"}
    DB -->|"DATABASE_URL set"| PG["PostgreSQL / Supabase"]
    DB -->|"Local default"| SQL["Node SQLite (WAL)"]

    API --> STORE{"File Storage<br/>lib/storage.ts"}
    STORE -->|"SUPABASE_URL set"| SB["Supabase Storage (Private)"]
    STORE -->|"Local default"| DISK["data/uploads/&lt;user-id&gt;/"]

    RAG & API --> AI{"AI Provider<br/>lib/ai.ts"}
    AI -->|"GEMINI_API_KEY"| GEM["Google Gemini API"]
    AI -->|"AI_API_KEY"| OAI["OpenAI-Compatible API"]
    AI -->|"Local default"| OLL["Local Ollama (Loopback)"]
```

---

## 🚀 Quick Start (Local)

Run LearnSphere completely locally with **SQLite** and **Ollama** — no cloud accounts or paid API keys required.

### Prerequisites

- **Node.js 22.13+** (Node.js 24 recommended; includes `node:sqlite`) and **npm**
- **Ollama** installed and running (`http://localhost:11434`) — [Download Ollama](https://ollama.com/download)

### 1. Pull Local AI Models

```powershell
ollama pull qwen2.5:7b
ollama pull qwen3-embedding:0.6b
ollama list
```

### 2. Install & Run

```powershell
git clone https://github.com/Dhrubo2525/studyai.git
cd studyai
npm.cmd install
Copy-Item .env.example .env.local
npm.cmd run dev
```

Open **[http://localhost:3000](http://localhost:3000)**, create an account, add a course, and upload a syllabus PDF or TXT file (sample files are provided in [`examples/`](examples/)).

> [!TIP]
> You can also use **Google Gemini** locally instead of Ollama by setting `GEMINI_API_KEY` in `.env.local`.

---

## ☁️ Cloud Deployment (Vercel + Supabase)

LearnSphere automatically switches to serverless-compatible adapters when cloud environment variables are configured:

1. **Database (`DATABASE_URL`)**: Connects via `pg` to PostgreSQL (e.g., Supabase Pooler). Tables and indexes initialize automatically and idempotently on first request.
2. **Private File Storage (`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`)**: Stores uploaded PDFs and TXT files in a private `study-materials` bucket.
3. **Cloud AI (`GEMINI_API_KEY` or `AI_API_KEY`)**: Uses Google Gemini (`gemini-2.5-flash` + `gemini-embedding-001` at 1024 dimensions) or any OpenAI-compatible endpoint.

### Deploy to Vercel

1. Push your repository to GitHub or import it in Vercel.
2. Add the following **Environment Variables** in Vercel Project Settings:
   - `DATABASE_URL` — PostgreSQL connection string (use the Supabase IPv4 Session/Transaction Pooler URL)
   - `SUPABASE_URL` — Your Supabase project URL *(recommended for private file uploads)*
   - `SUPABASE_SERVICE_ROLE_KEY` — Your Supabase service role key *(server-side only)*
   - `GEMINI_API_KEY` — Google AI Studio API key *(or `AI_API_KEY` + `AI_BASE_URL`)*
3. Deploy — `next build` and all App Router API handlers run out of the box.

---

## ⚙️ Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` | *(unset → SQLite)* | PostgreSQL connection string for production/cloud deployments. |
| `SUPABASE_URL` | *(optional)* | Supabase project URL for private file storage (`study-materials` bucket). |
| `SUPABASE_SERVICE_ROLE_KEY` | *(optional)* | Server-side Supabase key for private storage management. |
| `AI_PROVIDER` | `auto` | `auto`, `gemini`, `openai`, or `ollama`. |
| `GEMINI_API_KEY` | *(optional)* | Enables Google Gemini chat & 1024-dim embeddings. |
| `GEMINI_CHAT_MODEL` | `gemini-2.5-flash` | Gemini model used for tutoring, topic extraction, and quizzes. |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-001` | Gemini embedding model used for semantic retrieval. |
| `AI_API_KEY` / `AI_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible API credentials (OpenAI, OpenRouter, etc.). |
| `AI_CHAT_MODEL` / `AI_EMBEDDING_MODEL` | `gpt-4o-mini` / `text-embedding-3-small` | Model names for OpenAI-compatible providers. |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | Local Ollama endpoint (loopback enforced unless `OLLAMA_ALLOW_REMOTE=true`). |
| `OLLAMA_CHAT_MODEL` | `qwen2.5:7b` | Local Ollama chat model. |
| `OLLAMA_EMBEDDING_MODEL` | `qwen3-embedding:0.6b` | Local Ollama embedding model. |

> [!CAUTION]
> Never expose `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, or `AI_API_KEY` with a `NEXT_PUBLIC_` prefix. All AI and database calls execute strictly on the server.

---

## 🧪 Validation & Testing

Run TypeScript type-checking and production build verification:

```powershell
npm.cmd run typecheck
npm.cmd run build
```

Run the end-to-end smoke suite (automatically tests health, registration, course isolation, PDF/TXT extraction, study planner capacity limits, quiz scoring, topic mastery, preferences, analytics, and cleanup):

```powershell
# Terminal 1
npm.cmd run start -- -p 3100

# Terminal 2
node work/smoke.mjs
```

---

## 📁 Project Structure

```text
studyai/
├── app/                    # Next.js App Router pages, layouts, and API route handlers
│   ├── (auth)/             # Sign-in and registration routes
│   ├── (protected)/        # Authenticated workspace views
│   └── api/                # REST endpoints (auth, courses, docs, planner, tutor, quizzes, analytics, health)
├── components/             # App shell, AI status banner, and workspace view components
├── examples/               # Sample syllabus PDF and TXT files for quick testing
├── lib/                    # Core server adapters (db, ai, auth, storage, retrieval, planner, i18n)
├── migrations/             # PostgreSQL / Supabase reference SQL migrations
└── work/                   # End-to-end smoke test suite (smoke.mjs) and sample generation scripts
```

---

## 🔒 Privacy & Integrity

- **Strict tenant isolation**: Every course, document, chunk, study plan, quiz, and conversation query filters by the authenticated user's ID.
- **Grounded citations**: Tutor citations map directly to stored document filenames and page numbers; ungrounded general answers are explicitly labeled.
- **Server-verified grading**: Quiz answers are graded on the server, and topic mastery is derived strictly from saved attempts.
- **PDF requirement**: PDF extraction supports selectable-text PDFs (scanned/image-only PDFs require OCR and are rejected cleanly).
