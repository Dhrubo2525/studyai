<div align="center">

# LearnSphere AI

**Turn your syllabus into a study plan you can actually follow.**

Upload course materials, plan around your exam and available hours, and practice in English or বাংলা.

[![Open the live demo on Vercel](https://img.shields.io/badge/Live_demo-Open_LearnSphere-0F766E?style=for-the-badge&logo=vercel&logoColor=white)](https://learnsphere-studyai.vercel.app)

[How it works](#how-it-works) · [Run locally](#run-locally) · [Deploy](#deploy-to-vercel) · [Test](#testing)

![Next.js 15](https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![PostgreSQL and SQLite](https://img.shields.io/badge/Database-PostgreSQL_%7C_SQLite-336791?logo=postgresql&logoColor=white)
![Available in English and Bangla](https://img.shields.io/badge/Languages-English_%2F_Bangla-0F766E)

</div>

## How it works

| Step | What you can do |
| --- | --- |
| **Bring your syllabus** | Upload a selectable-text PDF or UTF-8 TXT file. Review and edit the topics extracted from its headings. |
| **Plan around your time** | Set an exam date, daily study hours, available weekdays, and break days. Preview your schedule before saving, and keep completed tasks when you replan. |
| **Ask about your course** | With an AI provider configured, ask questions in English or Bangla and follow citations back to the source document and page. |
| **Practice and review** | Generate course-grounded MCQs, get server-scored results, and use weak-topic recommendations to schedule review. Mastery is calculated after at least five answers across two attempts. |

[Try the live app](https://learnsphere-studyai.vercel.app) with the [sample syllabus PDF](examples/introduction-to-human-rights-syllabus.pdf) or [TXT version](examples/introduction-to-human-rights-syllabus.txt).

> [!NOTE]
> The hosted demo supports accounts, courses, PDF and TXT processing, study plans, and progress tracking. AI tutoring, AI topic extraction, and quiz generation require a cloud AI key. You can run those features locally with Ollama.

## Run locally

Use Node.js **22.13+** and npm. Node.js 24 is recommended for the built-in SQLite driver.

```bash
git clone https://github.com/Dhrubo2525/studyai.git
cd studyai
npm ci
cp .env.example .env.local
npm run dev
```

In PowerShell, use `Copy-Item .env.example .env.local` in place of `cp` if preferred. Open [localhost:3000](http://localhost:3000), create an account, and add a course.

### Enable local AI

[Install and start Ollama](https://ollama.com/download), then pull the default chat and embedding models.

```bash
ollama pull qwen2.5:7b
ollama pull qwen3-embedding:0.6b
```

You can also use Gemini locally by setting `GEMINI_API_KEY` in `.env.local`.

## Architecture

LearnSphere uses Next.js App Router, React, and TypeScript. The planner validates available study minutes before saving tasks. The tutor retrieves passages scoped to the signed-in user and course, and quizzes are graded on the server.

```mermaid
flowchart LR
    Browser["Student workspace<br/>English / Bangla"] --> App["Next.js<br/>Courses · Planner · Tutor · Quizzes"]
    App --> DB["Database<br/>SQLite locally · PostgreSQL in production"]
    App --> Files["Uploads<br/>Local disk · Private Supabase Storage"]
    App --> AI["AI provider<br/>Ollama · Gemini · OpenAI-compatible API"]
```

- Uploaded PDFs must contain selectable text and have at most 100 pages. Scanned PDFs require OCR before upload.
- Course data and uploaded documents are scoped to the signed-in account. Production PostgreSQL tables use row-level security and uploads use a private Supabase bucket.

## Deploy to Vercel

1. Import the repository into Vercel or link your checkout with `vercel link`.
2. Configure the **Production** environment variables below. For Supabase, use the PostgreSQL pooler connection string for `DATABASE_URL`.
3. Deploy from Vercel or run `vercel deploy --prod`. The application initializes its PostgreSQL tables on first use.
4. Open `/api/health` on the deployed URL and confirm the app reports `postgresql`.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. Local development defaults to SQLite when unset. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Store PDFs and TXT files in the private `study-materials` bucket. |
| `GEMINI_API_KEY` | Optional. Enables Gemini chat and embeddings. |
| `AI_API_KEY`, `AI_BASE_URL` | Optional. Enables an OpenAI-compatible provider. Set the base URL for providers other than OpenAI. |
| `AI_PROVIDER` | Defaults to `auto`. Set to `gemini`, `openai`, or `ollama` to select a provider explicitly. |

See [`.env.example`](.env.example) for model and endpoint overrides. Keep database credentials, storage keys, and AI keys in server-side environment variables.

The live deployment runs Vercel Functions in Singapore near its Supabase database. If you deploy with a database in another region, adjust [`vercel.json`](vercel.json) accordingly.

## Testing

```bash
npm run typecheck
npm run build
npm run start -- -p 3100
```

In a second terminal, run `node work/smoke.mjs`. The suite exercises authentication, course isolation, file extraction, planning, quiz scoring, mastery, and progress analytics using temporary accounts.

## Project structure

| Path | Contents |
| --- | --- |
| [`app/`](app/) | Landing page, authenticated workspace, and API routes |
| [`components/`](components/) | Workspace UI, navigation, and AI status |
| [`lib/`](lib/) | Authentication, database and storage adapters, planning, and AI retrieval |
| [`examples/`](examples/) | Sample syllabus documents for trying the workflow |
| [`migrations/`](migrations/) | PostgreSQL and Supabase reference SQL |
| [`work/smoke.mjs`](work/smoke.mjs) | End-to-end smoke suite |
