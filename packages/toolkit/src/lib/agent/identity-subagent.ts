import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";
import type { AgentWorktreeReport } from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import type { AgentsClient } from "./client.ts";
import { localSessionFileKey, readLocalSessionRecord } from "./state.ts";

const SessionIdSchema = z
  .string()
  .min(1)
  .max(500)
  .regex(/^[\w-]+$/u);

const SubagentPayloadSchema = z.looseObject({
  session_id: SessionIdSchema,
  agent_id: SessionIdSchema,
  agent_type: z.string().optional(),
  cwd: z.string().optional(),
  transcript_path: z.string().nullish(),
  agent_transcript_path: z.string().nullish(),
  model: z.string().optional(),
  reason: z.string().optional(),
  parent_thread_id: z.string().nullish(),
});

const RolloutMetaSchema = z.looseObject({
  type: z.string().optional(),
  payload: z
    .looseObject({
      parent_thread_id: z.string().nullish(),
      source: z
        .looseObject({
          subagent: z
            .looseObject({
              thread_spawn: z
                .looseObject({
                  parent_thread_id: z.string().nullish(),
                })
                .optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

export type IdentityDispatch =
  | "session-start"
  | "session-end"
  | "subagent-start"
  | "subagent-stop";

export type SubagentHookClient = Pick<AgentsClient, "register" | "end"> &
  Partial<Pick<AgentsClient, "reportWorktree">>;

export function nonEmpty(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export function compactRecord(
  entries: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

export function tryMachineId(host: string): string | undefined {
  try {
    return normalizeMachineId(host);
  } catch {
    return undefined;
  }
}

export function classifyIdentityEvent(
  input: unknown,
  event: "start" | "end" | undefined,
): IdentityDispatch {
  const name = z
    .looseObject({ hook_event_name: z.string().optional() })
    .safeParse(input);
  const hook = name.success ? nonEmpty(name.data.hook_event_name) : undefined;
  if (hook === "SubagentStart") return "subagent-start";
  if (hook === "SubagentStop") return "subagent-stop";
  if (hook === "SessionEnd") return "session-end";
  if (hook === "SessionStart") return "session-start";
  return event === "end" ? "session-end" : "session-start";
}

/**
 * Codex `SubagentStart.session_id` is the shared root session id, which is
 * not always the immediate parent thread. `SubagentStart.transcript_path` is
 * the child rollout (`hook_transcript_path`). That file records the immediate
 * parent as `session_meta.payload.parent_thread_id` (and
 * `source.subagent.thread_spawn.parent_thread_id`). The same edge is
 * `thread_spawn_edges.parent_thread_id` in `~/.codex/state_5.sqlite`. An
 * explicit hook `parent_thread_id` is accepted when a payload includes one.
 * When none of those fields are present, the child is registered with no
 * parentKey — `session_id` is not used as a stand-in.
 * `SubagentStop.transcript_path` is the parent transcript; stop does not
 * read it.
 */
export async function codexParentKey(input: {
  readonly childThreadId: string;
  readonly transcriptPath: string | undefined;
  readonly home: string;
  readonly hookParentThreadId?: string | undefined;
}): Promise<string | undefined> {
  const parent =
    (await parentThreadIdFromRollout(input.transcriptPath)) ??
    (await parentThreadIdFromSpawnEdges(input.home, input.childThreadId)) ??
    nonEmpty(input.hookParentThreadId);
  if (
    parent === undefined ||
    parent === input.childThreadId ||
    !SessionIdSchema.safeParse(parent).success
  ) {
    return undefined;
  }
  return `codex:${parent}`;
}

async function parentThreadIdFromRollout(
  filePath: string | undefined,
): Promise<string | undefined> {
  if (filePath === undefined) return undefined;
  let raw: string;
  try {
    raw = await Bun.file(filePath)
      .slice(0, 64 * 1024)
      .text();
  } catch {
    return undefined;
  }
  const lineEnd = raw.indexOf("\n");
  const line = (lineEnd === -1 ? raw : raw.slice(0, lineEnd)).trim();
  if (line.length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  const record = RolloutMetaSchema.safeParse(parsed);
  if (!record.success || record.data.type !== "session_meta") return undefined;
  const payload = record.data.payload;
  return (
    nonEmpty(payload?.parent_thread_id) ??
    nonEmpty(payload?.source?.subagent?.thread_spawn?.parent_thread_id)
  );
}

async function parentThreadIdFromSpawnEdges(
  home: string,
  childThreadId: string,
): Promise<string | undefined> {
  const file = path.join(home, ".codex", "state_5.sqlite");
  if (!(await Bun.file(file).exists())) return undefined;
  try {
    const db = new Database(file, { readonly: true });
    try {
      const row: unknown = db
        .query(
          "SELECT parent_thread_id FROM thread_spawn_edges WHERE child_thread_id = ? LIMIT 1",
        )
        .get(childThreadId);
      const parsed = z
        .object({ parent_thread_id: z.string().nullable() })
        .safeParse(row);
      return parsed.success
        ? nonEmpty(parsed.data.parent_thread_id)
        : undefined;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

export function herdrLocationEnvFields(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return compactRecord({
    herdrSpace: nonEmpty(env["HERDR_SPACE_ID"]) ?? nonEmpty(env["HC_SPACE_ID"]),
    herdrSpaceName:
      nonEmpty(env["HERDR_SPACE_NAME"]) ?? nonEmpty(env["HC_SPACE_NAME"]),
    herdrTab: nonEmpty(env["HERDR_TAB_ID"]) ?? nonEmpty(env["HC_TAB_ID"]),
    herdrTabName:
      nonEmpty(env["HERDR_TAB_NAME"]) ?? nonEmpty(env["HC_TAB_NAME"]),
    herdrPane: nonEmpty(env["HERDR_PANE_ID"]) ?? nonEmpty(env["HC_PANE_ID"]),
  });
}

function herdrFields(
  env: Readonly<Record<string, string | undefined>>,
  host: string,
): Record<string, string> {
  return compactRecord({
    hostname: host,
    machineId: nonEmpty(env["AGENT_MACHINE_ID"]) ?? tryMachineId(host),
    herdrCoreId: nonEmpty(env["HERDR_CORE_ID"]) ?? nonEmpty(env["HC_CORE_ID"]),
    hcTerminal: nonEmpty(env["HC_TERMINAL_ID"]),
    hcAddress: nonEmpty(env["HC_ADDRESS"]),
    ...herdrLocationEnvFields(env),
  });
}

async function gitToplevel(cwd: string): Promise<string | undefined> {
  const result = Bun.spawnSync(
    ["git", "-C", cwd, "rev-parse", "--show-toplevel"],
    { stdout: "pipe", stderr: "ignore", windowsHide: true },
  );
  if (result.exitCode !== 0) return undefined;
  const text = result.stdout.toString().trim();
  if (text.length === 0) return undefined;
  try {
    return await realpath(text);
  } catch {
    return text;
  }
}

async function childWorktreePath(input: {
  readonly sessionsDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly harness: string;
  readonly parentSessionId: string;
  readonly childCwd: string | undefined;
}): Promise<string | undefined> {
  const childCwd = nonEmpty(input.childCwd);
  if (childCwd === undefined) return undefined;
  const parent = await readLocalSessionRecord(
    input.sessionsDir,
    localSessionFileKey(input.env, input.harness, input.parentSessionId),
  );
  const parentCwd = nonEmpty(parent?.cwd);
  if (parentCwd === undefined) return undefined;
  const [childTop, parentTop] = await Promise.all([
    gitToplevel(childCwd),
    gitToplevel(parentCwd),
  ]);
  if (
    childTop === undefined ||
    parentTop === undefined ||
    childTop === parentTop
  ) {
    return undefined;
  }
  return childTop;
}

type SubagentPayload = z.infer<typeof SubagentPayloadSchema>;

async function endSubagent(
  client: SubagentHookClient,
  childKey: string,
  reason: string | undefined,
  nowIso: string,
): Promise<void> {
  try {
    await client.end(
      {
        agentKey: childKey,
        exitReason: nonEmpty(reason) ?? "subagent_stopped",
        endedAt: nowIso,
      },
      { timeoutMs: 2000 },
    );
  } catch {
    // Best-effort: stopping a child must not fail the parent hook.
  }
}

async function subagentParentKey(input: {
  readonly harness: "claude-code" | "cursor" | "codex";
  readonly parsed: SubagentPayload;
  readonly environment: Readonly<Record<string, string | undefined>>;
}): Promise<string | undefined> {
  if (input.harness === "claude-code") {
    return `claude-code:${input.parsed.session_id}`;
  }
  if (input.harness !== "codex") return undefined;
  return codexParentKey({
    childThreadId: input.parsed.agent_id,
    transcriptPath:
      nonEmpty(input.parsed.transcript_path) ??
      nonEmpty(input.parsed.agent_transcript_path),
    home: nonEmpty(input.environment["HOME"]) ?? os.homedir(),
    hookParentThreadId: nonEmpty(input.parsed.parent_thread_id),
  });
}

async function registerSubagent(input: {
  readonly client: SubagentHookClient;
  readonly harness: "claude-code" | "cursor" | "codex";
  readonly childKey: string;
  readonly parsed: SubagentPayload;
  readonly parentKey: string | undefined;
  readonly copied: Record<string, string>;
  readonly nowIso: string;
}): Promise<void> {
  const name =
    nonEmpty(input.parsed.agent_type)?.slice(0, 200) ?? input.harness;
  try {
    await input.client.register(
      {
        agent: {
          key: input.childKey,
          kind: "agent",
          name,
          metadata: {
            harness: input.harness,
            sessionId: input.parsed.agent_id,
            ...compactRecord({
              parentKey: input.parentKey,
              model: nonEmpty(input.parsed.model),
              cwd: nonEmpty(input.parsed.cwd),
              sessionFile:
                nonEmpty(input.parsed.agent_transcript_path) ??
                nonEmpty(input.parsed.transcript_path),
              ...input.copied,
            }),
          },
        },
        status: "active",
        source: `identity-hook:${input.harness}`,
        observedAt: input.nowIso,
      },
      { timeoutMs: 2000 },
    );
  } catch {
    // Best-effort registration.
  }
}

async function reportChildWorktree(input: {
  readonly client: SubagentHookClient;
  readonly harness: "claude-code" | "cursor" | "codex";
  readonly childKey: string;
  readonly parsed: SubagentPayload;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly sessionsDir: string;
  readonly copied: Record<string, string>;
  readonly nowIso: string;
}): Promise<void> {
  const machineId = input.copied["machineId"];
  if (machineId === undefined || input.client.reportWorktree === undefined) {
    return;
  }
  const worktreePath = await childWorktreePath({
    sessionsDir: input.sessionsDir,
    env: input.environment,
    harness: input.harness,
    parentSessionId: input.parsed.session_id,
    childCwd: input.parsed.cwd,
  });
  if (worktreePath === undefined) return;
  const hostname = input.copied["hostname"];
  const report: AgentWorktreeReport = {
    machineId,
    path: worktreePath,
    agentKey: input.childKey,
    createdByAgent: true,
    observedAt: input.nowIso,
    ...(hostname === undefined ? {} : { hostname }),
  };
  try {
    await input.client.reportWorktree(report, { timeoutMs: 2000 });
  } catch {
    // Best-effort: the child registration stands without the worktree.
  }
}

export async function runSubagentIdentity(input: {
  readonly harness: "claude-code" | "cursor" | "codex";
  readonly kind: "subagent-start" | "subagent-stop";
  readonly payload: unknown;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly sessionsDir: string;
  readonly hostname: string;
  readonly nowIso: string;
  readonly client: SubagentHookClient | null;
}): Promise<Record<string, unknown>> {
  const parsed = SubagentPayloadSchema.parse(input.payload);
  const childKey = `${input.harness}:${parsed.agent_id}`;
  if (input.kind === "subagent-stop") {
    if (input.client !== null) {
      await endSubagent(input.client, childKey, parsed.reason, input.nowIso);
    }
    return {};
  }
  if (input.client === null) return {};
  const copied = herdrFields(input.environment, input.hostname);
  await registerSubagent({
    client: input.client,
    harness: input.harness,
    childKey,
    parsed,
    parentKey: await subagentParentKey({
      harness: input.harness,
      parsed,
      environment: input.environment,
    }),
    copied,
    nowIso: input.nowIso,
  });
  await reportChildWorktree({
    client: input.client,
    harness: input.harness,
    childKey,
    parsed,
    environment: input.environment,
    sessionsDir: input.sessionsDir,
    copied,
    nowIso: input.nowIso,
  });
  return {};
}
