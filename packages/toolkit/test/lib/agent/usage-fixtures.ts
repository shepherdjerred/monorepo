import { Database } from "bun:sqlite";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const KIMI_SESSION_ID = "session_00000000-0000-4000-8000-00000000a001";
const KIMI_WORKDIR = "wd_project_0123456789ab";
const KIMI_CREATED_MS = 1_794_000_000_000;
const KIMI_UPDATED_MS = 1_794_000_600_000;
const KIMI_T0 = KIMI_CREATED_MS + 1000;

export const MUSE_SESSION_ID = "019a0000-0000-7000-8000-00000000b001";
export const MUSE_FORK_ID = "019a0000-0000-7000-8000-00000000b003";
const MUSE_SUBAGENT_ID = "019a0000-0000-7000-8000-00000000b002";
const MUSE_CREATED_US = 1_794_000_000_000_000;
const MUSE_UPDATED_US = 1_794_000_900_000_000;
const MUSE_T0 = MUSE_CREATED_US + 1_000_000;

function jsonl(records: readonly Record<string, unknown>[]): string {
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

const STEP_USAGE = {
  inputOther: 1000,
  output: 200,
  inputCacheRead: 5000,
  inputCacheCreation: 300,
};

export function kimiMainWire(): Record<string, unknown>[] {
  return [
    { type: "metadata", protocol_version: "1.5", created_at: KIMI_T0 },
    {
      type: "usage.record",
      agentId: "main",
      model: "kimi-code/k3.1-pro",
      usage: STEP_USAGE,
      usageScope: "turn",
      time: KIMI_T0 + 8,
    },
    {
      type: "usage.record",
      agentId: "main",
      model: "kimi-code/k3.1-pro",
      usage: { inputOther: 9e6, output: 9e6, inputCacheRead: 0 },
      usageScope: "session",
      time: KIMI_T0 + 9,
    },
  ];
}

export async function writeKimiFixture(
  sessionsDir: string,
  main: readonly Record<string, unknown>[] = kimiMainWire(),
): Promise<{ readonly sessionsDir: string; readonly sessionDir: string }> {
  const sessionDir = path.join(sessionsDir, KIMI_WORKDIR, KIMI_SESSION_ID);
  const agents = path.join(sessionDir, "agents");
  await mkdir(path.join(agents, "main"), { recursive: true });
  await writeFile(
    path.join(sessionDir, "state.json"),
    JSON.stringify({
      id: KIMI_SESSION_ID,
      version: 2,
      cwd: "/Users/example/project",
      archived: false,
      agents: {
        main: { homedir: path.join(agents, "main"), type: "main" },
      },
      custom: {},
      title: "Kimi fixture title",
      createdAt: KIMI_CREATED_MS,
      updatedAt: KIMI_UPDATED_MS,
    }),
  );
  await writeFile(path.join(agents, "main", "wire.jsonl"), jsonl(main));
  return { sessionsDir, sessionDir };
}

let sequence = 0;

function museEvent(
  streamId: string,
  offsetUs: number,
  payloadType: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  sequence += 1;
  return {
    schema_version: 1,
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    stream: { kind: "session", id: streamId },
    sequence,
    recorded_at: MUSE_T0 + offsetUs,
    record_type: "event",
    durability: "durable",
    causation_id: null,
    payload_type: payloadType,
    payload_schema_version: 1,
    payload,
  };
}

function museRun(
  streamId: string,
  offsetUs: number,
  eventValue: Record<string, unknown>,
): Record<string, unknown> {
  return museEvent(streamId, offsetUs, "runtime.session", {
    kind: "run",
    run_id: "run-1",
    event: eventValue,
  });
}

function museUsage(
  overrides: Record<string, number> = {},
): Record<string, number> {
  return {
    input_tokens: 10_000,
    output_tokens: 300,
    cached_tokens: 8000,
    cache_write_tokens: 0,
    cache_read_tokens: 8000,
    reasoning_tokens: 100,
    ...overrides,
  };
}

const SESSIONS_TABLE = `
  CREATE TABLE sessions (
    session_id TEXT UNIQUE,
    session_stream_id TEXT NOT NULL,
    session_dir TEXT NOT NULL,
    session_log_path TEXT NOT NULL,
    layout TEXT NOT NULL,
    workspace_root TEXT,
    workspace_key TEXT,
    provider_id TEXT,
    model_id TEXT,
    git_branch TEXT,
    title TEXT NOT NULL,
    first_user_prompt TEXT,
    search_text TEXT NOT NULL,
    created_at_us INTEGER,
    updated_at_us INTEGER,
    prompt_count INTEGER NOT NULL,
    status TEXT NOT NULL,
    msp_branch TEXT,
    msp_kind TEXT,
    msp_parent_session_id TEXT,
    msp_fork_source_session_id TEXT
  )`;

export type MuseFixture = {
  readonly museRoot: string;
  readonly sessionDir: string;
  readonly dbPath: string;
};

export async function writeMuseFixture(museRoot: string): Promise<MuseFixture> {
  const sessionDir = path.join(
    museRoot,
    "sessions/2026/11/11",
    MUSE_SESSION_ID,
  );
  const subagentDir = path.join(sessionDir, "subagent", MUSE_SUBAGENT_ID);
  await mkdir(subagentDir, { recursive: true });
  const logPath = path.join(sessionDir, "session.jsonl");
  await writeFile(
    logPath,
    jsonl([
      museRun(MUSE_SESSION_ID, 7, {
        kind: "model_completed",
        usage: museUsage(),
        duration_ms: 900,
        finish_reason: "tool_calls",
        model: "muse-wonder-1.0",
        estimated_prompt_tokens: 10_100,
      }),
    ]),
  );
  const dbPath = path.join(museRoot, "session-index.db");
  const database = new Database(dbPath);
  database.run(SESSIONS_TABLE);
  database.run(
    `INSERT INTO sessions (session_id, session_stream_id, session_dir,
         session_log_path, layout, workspace_root, workspace_key, provider_id,
         model_id, git_branch, title, first_user_prompt, search_text,
         created_at_us, updated_at_us, prompt_count, status, msp_branch,
         msp_kind, msp_parent_session_id)
       VALUES (?, ?, ?, ?, 'session_jsonl', '/Users/example/project',
         '/Users/example/project', 'meta', '', NULL, 'Muse fixture title',
         'Plan the work', 'plan', ?, ?, 1, 'valid', 'muse-index-branch',
         'root', NULL)`,
    [
      MUSE_SESSION_ID,
      MUSE_SESSION_ID,
      sessionDir,
      logPath,
      MUSE_CREATED_US,
      MUSE_UPDATED_US,
    ],
  );
  database.close();
  return { museRoot, sessionDir, dbPath };
}

export async function addMuseFork(
  fixture: MuseFixture,
  title = "Muse fork title",
): Promise<string> {
  const id = MUSE_FORK_ID;
  const sessionDir = path.join(fixture.museRoot, "sessions/2026/11/12", id);
  await mkdir(sessionDir, { recursive: true });
  const logPath = path.join(sessionDir, "session.jsonl");
  await writeFile(
    logPath,
    jsonl([
      museRun(id, 31, {
        kind: "model_completed",
        usage: museUsage({
          input_tokens: 500,
          cached_tokens: 0,
          cache_read_tokens: 0,
        }),
        model: "muse-wonder-1.0",
      }),
    ]),
  );
  const database = new Database(fixture.dbPath);
  database.run(
    `INSERT INTO sessions (session_id, session_stream_id, session_dir,
         session_log_path, layout, workspace_root, title, search_text,
         created_at_us, updated_at_us, prompt_count, status,
         msp_fork_source_session_id)
       VALUES (?, ?, ?, ?, 'session_jsonl', '/Users/example/project', ?, '',
         ?, ?, 1, 'valid', ?)`,
    [
      id,
      id,
      sessionDir,
      logPath,
      title,
      MUSE_UPDATED_US + 1,
      MUSE_UPDATED_US + 2,
      MUSE_SESSION_ID,
    ],
  );
  database.close();
  return path.relative(fixture.museRoot, logPath);
}
