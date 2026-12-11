import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { Pool, types as pgTypes, type PoolClient } from "pg";

// Parse PostgreSQL int8/bigint (COUNT, SUM) as JS numbers to match SQLite behavior.
pgTypes.setTypeParser(20, (value) => Number(value));

const globalForDb = globalThis as typeof globalThis & {
  learnsphereSqlite?: DatabaseSync;
  learnspherePgPool?: Pool;
  learnsphereDbInit?: Promise<void>;
  learnsphereSqliteTxQueue?: Promise<void>;
};

const txStorage = new AsyncLocalStorage<PoolClient>();

function postgresUrl(): string | null {
  const url = (process.env.DATABASE_URL || process.env.POSTGRES_URL || "").trim();
  return url || null;
}

export function isPostgres(): boolean {
  return Boolean(postgresUrl());
}

function getPool(): Pool {
  if (!globalForDb.learnspherePgPool) {
    const connectionString = postgresUrl()!;
    const isLocal = /localhost|127\.0\.0\.1/i.test(connectionString);
    globalForDb.learnspherePgPool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 15_000,
      ssl: isLocal ? false : { rejectUnauthorized: false },
    });
  }
  return globalForDb.learnspherePgPool;
}

async function getSqlite(): Promise<DatabaseSync> {
  if (!globalForDb.learnsphereSqlite) {
    const { DatabaseSync } = await import("node:sqlite");
    const dataDir = path.join(process.cwd(), "data");
    mkdirSync(dataDir, { recursive: true });
    const instance = new DatabaseSync(path.join(dataDir, "learnsphere.sqlite"));
    instance.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    globalForDb.learnsphereSqlite = instance;
  }
  return globalForDb.learnsphereSqlite;
}

function toPgPlaceholders(sql: string): string {
  let out = "";
  let index = 1;
  let inSingleQuote = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        out += sql[++i];
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (ch === "?" && !inSingleQuote) {
      out += `$${index++}`;
      continue;
    }
    out += ch;
  }
  return out;
}

const SHARED_DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL DEFAULT '',
    education_level TEXT NOT NULL DEFAULT '',
    institution_name TEXT NOT NULL DEFAULT '',
    preferred_language TEXT NOT NULL DEFAULT 'en',
    preferred_theme TEXT NOT NULL DEFAULT 'dark',
    daily_study_hours DOUBLE PRECISION NOT NULL DEFAULT 2,
    available_weekdays TEXT NOT NULL DEFAULT '[1,2,3,4,5,6,0]',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS courses (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_name TEXT NOT NULL,
    course_code TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    academic_level TEXT NOT NULL DEFAULT '',
    exam_date TEXT,
    preferred_language TEXT NOT NULL DEFAULT 'en',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    file_type TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    page_count INTEGER NOT NULL DEFAULT 0,
    processing_status TEXT NOT NULL DEFAULT 'processed',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS document_chunks (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    chunk_text TEXT NOT NULL,
    page_number INTEGER NOT NULL,
    embedding TEXT,
    embedding_model TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS topics (
    id TEXT PRIMARY KEY,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    parent_topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
    topic_name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    difficulty_level TEXT NOT NULL DEFAULT 'medium',
    estimated_minutes INTEGER NOT NULL DEFAULT 45,
    source_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    source_page INTEGER,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS study_plans (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    exam_date TEXT NOT NULL,
    daily_available_minutes INTEGER NOT NULL,
    plan_status TEXT NOT NULL DEFAULT 'active',
    available_weekdays TEXT NOT NULL DEFAULT '[1,2,3,4,5,6,0]',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS plan_previews (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    details TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS study_tasks (
    id TEXT PRIMARY KEY,
    study_plan_id TEXT NOT NULL REFERENCES study_plans(id) ON DELETE CASCADE,
    topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
    task_title TEXT NOT NULL,
    task_type TEXT NOT NULL DEFAULT 'study',
    scheduled_date TEXT NOT NULL,
    estimated_minutes INTEGER NOT NULL,
    priority TEXT NOT NULL DEFAULT 'normal',
    completion_status TEXT NOT NULL DEFAULT 'pending',
    completed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS quizzes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
    difficulty TEXT NOT NULL,
    total_questions INTEGER NOT NULL,
    language TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS quiz_questions (
    id TEXT PRIMARY KEY,
    quiz_id TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
    question_text TEXT NOT NULL,
    question_type TEXT NOT NULL,
    options TEXT NOT NULL,
    correct_answer TEXT NOT NULL,
    explanation TEXT NOT NULL DEFAULT '',
    source_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    source_page INTEGER,
    sort_order INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS quiz_attempts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    quiz_id TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    score DOUBLE PRECISION NOT NULL,
    total_questions INTEGER NOT NULL,
    correct_answers INTEGER NOT NULL,
    time_spent INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, quiz_id)
  )`,
  `CREATE TABLE IF NOT EXISTS quiz_answers (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
    question_id TEXT NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
    selected_answer TEXT NOT NULL,
    is_correct INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS topic_mastery (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    mastery_score DOUBLE PRECISION NOT NULL,
    mastery_status TEXT NOT NULL,
    assessed_question_count INTEGER NOT NULL DEFAULT 0,
    last_assessed_at TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, topic_id)
  )`,
  `CREATE TABLE IF NOT EXISTS tutor_conversations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS tutor_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES tutor_conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
    message_content TEXT NOT NULL,
    citations TEXT NOT NULL DEFAULT '[]',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS ai_usage (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS idx_courses_user ON courses(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_documents_course ON documents(course_id)`,
  `CREATE INDEX IF NOT EXISTS idx_chunks_course ON document_chunks(course_id)`,
  `CREATE INDEX IF NOT EXISTS idx_chunks_user_course ON document_chunks(user_id, course_id)`,
  `CREATE INDEX IF NOT EXISTS idx_topics_course ON topics(course_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_date ON study_tasks(scheduled_date)`,
  `CREATE INDEX IF NOT EXISTS idx_quizzes_user ON quizzes(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_attempts_user ON quiz_attempts(user_id, completed_at)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_conversation ON tutor_messages(conversation_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_usage_user ON ai_usage(user_id, created_at)`,
];

async function initSchema(): Promise<void> {
  if (isPostgres()) {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(843425530)");
      for (const stmt of SHARED_DDL_STATEMENTS) {
        await client.query(stmt);
      }
      // The app handles authorization itself and connects as the table owner.
      // Block direct access through the Supabase Data API without adding policies.
      for (const stmt of SHARED_DDL_STATEMENTS) {
        const table = /^CREATE TABLE IF NOT EXISTS (\w+)/.exec(stmt)?.[1];
        if (table) await client.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      }
      await client.query(`ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS embedding_model TEXT`);
      await client.query(`ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0`);
      await client.query(`ALTER TABLE tutor_messages ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0`);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return;
  }

  const sqlite = await getSqlite();
  for (const stmt of SHARED_DDL_STATEMENTS) {
    sqlite.exec(stmt);
  }
  const ensureColumn = (table: string, col: string, definition: string) => {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === col)) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${definition}`);
    }
  };
  ensureColumn("document_chunks", "embedding_model", "TEXT");
  ensureColumn("quiz_questions", "sort_order", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("tutor_messages", "sort_order", "INTEGER NOT NULL DEFAULT 0");
}

export async function ensureDb(): Promise<void> {
  if (!globalForDb.learnsphereDbInit) {
    globalForDb.learnsphereDbInit = initSchema().catch((err) => {
      globalForDb.learnsphereDbInit = undefined;
      throw err;
    });
  }
  await globalForDb.learnsphereDbInit;
}

export async function rows<T>(sql: string, ...params: unknown[]): Promise<T[]> {
  await ensureDb();
  if (isPostgres()) {
    const client = txStorage.getStore() ?? getPool();
    const res = await client.query(toPgPlaceholders(sql), params);
    return res.rows as T[];
  }
  const sqlite = await getSqlite();
  return sqlite.prepare(sql).all(...(params as SQLInputValue[])) as T[];
}

export async function row<T>(sql: string, ...params: unknown[]): Promise<T | undefined> {
  await ensureDb();
  if (isPostgres()) {
    const client = txStorage.getStore() ?? getPool();
    const res = await client.query(toPgPlaceholders(sql), params);
    return res.rows[0] as T | undefined;
  }
  const sqlite = await getSqlite();
  return sqlite.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined;
}

export async function run(sql: string, ...params: unknown[]): Promise<{ changes: number }> {
  await ensureDb();
  if (isPostgres()) {
    const client = txStorage.getStore() ?? getPool();
    const res = await client.query(toPgPlaceholders(sql), params);
    return { changes: res.rowCount ?? 0 };
  }
  const sqlite = await getSqlite();
  const res = sqlite.prepare(sql).run(...(params as SQLInputValue[]));
  return { changes: Number(res.changes ?? 0) };
}

export async function inTransaction<T>(work: () => Promise<T> | T): Promise<T> {
  await ensureDb();
  if (isPostgres()) {
    const existing = txStorage.getStore();
    if (existing) return await work();
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const result = await txStorage.run(client, async () => await work());
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  const runSqliteTx = async (): Promise<T> => {
    const sqlite = await getSqlite();
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const result = await work();
      sqlite.exec("COMMIT");
      return result;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  };

  const prev = globalForDb.learnsphereSqliteTxQueue ?? Promise.resolve();
  const next = prev.then(runSqliteTx, runSqliteTx);
  globalForDb.learnsphereSqliteTxQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function consumeAiAllowance(userId: string, maxPerHour = 30): Promise<boolean> {
  const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
  const oneHourAgo = new Date(Date.now() - 3600_000).toISOString();
  const nowIso = new Date().toISOString();
  return inTransaction(async () => {
    await run("DELETE FROM ai_usage WHERE created_at < ?", twoHoursAgo);
    const usedRow = await row<{ n: number }>(
      "SELECT COUNT(*) n FROM ai_usage WHERE user_id=? AND created_at >= ?",
      userId,
      oneHourAgo,
    );
    const used = Number(usedRow?.n ?? 0);
    if (used >= maxPerHour) return false;
    await run("INSERT INTO ai_usage (id,user_id,created_at) VALUES (?,?,?)", randomUUID(), userId, nowIso);
    return true;
  });
}
