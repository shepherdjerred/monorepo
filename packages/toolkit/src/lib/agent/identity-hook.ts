import { appendFile } from "node:fs/promises";
import os from "node:os";
import {
  detectEffort,
  detectHarnessVersion,
  normalizeMachineId,
} from "@shepherdjerred/agent-identity/detect";
import { z } from "zod";
import type { AgentsClient } from "./client.ts";
import {
  classifyIdentityEvent,
  codexParentKey,
  compactRecord,
  runSubagentIdentity,
} from "./identity-subagent.ts";
import {
  defaultAgentReporterPaths,
  localSessionFileKey,
  readLocalSessionRecord,
  removeLocalSessionRecord,
  writeLocalSessionRecord,
  type LocalSessionRecord,
} from "./state.ts";

export const SessionSchema = z
  .string()
  .min(1)
  .max(500)
  .regex(/^[\w-]+$/u);

const ClaudeHookSchema = z.looseObject({
  session_id: SessionSchema,
  transcript_path: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  cwd: z.string().optional(),
  reason: z.string().optional(),
});

const CursorHookSchema = z.looseObject({
  conversation_id: SessionSchema,
  tool_name: z.literal("Shell"),
  tool_input: z.looseObject({
    command: z.string(),
    working_directory: z.string().optional(),
  }),
  model: z.string().optional(),
  reason: z.string().optional(),
});

const CursorEndSchema = z.looseObject({
  conversation_id: SessionSchema,
  reason: z.string().optional(),
});

const CodexHookSchema = z.looseObject({
  session_id: SessionSchema.optional(),
  thread_id: SessionSchema.optional(),
  rollout_path: z.string().nullish(),
  transcript_path: z.string().nullish(),
  model: z.string().optional(),
  effort: z.string().optional(),
  cwd: z.string().optional(),
  reason: z.string().optional(),
});

export type IdentityHookEvent = "start" | "end";

export type IdentityHookClient = Pick<AgentsClient, "register" | "end"> &
  Partial<Pick<AgentsClient, "reportWorktree">>;

export type IdentityHookOptions = {
  readonly event?: IdentityHookEvent | undefined;
  readonly sessionsDir?: string | undefined;
  readonly client?: IdentityHookClient | null | undefined;
  readonly hostname?: string | undefined;
  readonly now?: (() => Date) | undefined;
  readonly writeState?: boolean | undefined;
};

type SupportedHarness = "claude-code" | "cursor" | "codex";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function tryMachineId(host: string): string | undefined {
  try {
    return normalizeMachineId(host);
  } catch {
    return undefined;
  }
}

export function claudeIdentityExports(input: unknown): string {
  const event = ClaudeHookSchema.parse(input);
  return `export TRACKER_ACTOR_HARNESS='claude-code'\nexport CLAUDE_CODE_SESSION_ID=${shellQuote(event.session_id)}\n${event.transcript_path === undefined ? "" : `export CLAUDE_TRANSCRIPT_PATH=${shellQuote(event.transcript_path)}\n`}`;
}

export function cursorIdentityInput(input: unknown) {
  const event = CursorHookSchema.parse(input);
  const exports = [
    "export TRACKER_ACTOR_HARNESS='cursor'",
    `export CURSOR_CONVERSATION_ID=${shellQuote(event.conversation_id)}`,
  ];
  if (event.model !== undefined) {
    exports.push(`export TRACKER_ACTOR_MODEL=${shellQuote(event.model)}`);
  }
  return {
    updated_input: {
      ...event.tool_input,
      command: `${exports.join("\n")}\n${event.tool_input.command}`,
    },
  };
}

export function codexIdentityExports(input: unknown): string {
  const event = CodexHookSchema.parse(input);
  const sessionId = event.thread_id ?? event.session_id;
  if (sessionId === undefined) {
    throw new Error("Codex identity hook requires thread_id or session_id");
  }
  const rollout = event.rollout_path ?? event.transcript_path ?? undefined;
  return [
    "export TRACKER_ACTOR_HARNESS='codex'",
    `export CODEX_THREAD_ID=${shellQuote(sessionId)}`,
    ...(rollout === undefined
      ? []
      : [`export CODEX_ROLLOUT_PATH=${shellQuote(rollout)}`]),
    ...(event.model === undefined
      ? []
      : [`export AGENT_MODEL=${shellQuote(event.model)}`]),
    ...(event.effort === undefined
      ? []
      : [`export AGENT_EFFORT=${shellQuote(event.effort)}`]),
  ]
    .map((line) => `${line}\n`)
    .join("");
}

export type ParsedHookSession = {
  readonly harness: SupportedHarness;
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  readonly model: string | undefined;
  readonly effort: string | undefined;
  readonly cwd: string | undefined;
  readonly reason: string | undefined;
  readonly parentKey?: string | undefined;
};

export function parseStartSession(
  harness: SupportedHarness,
  input: unknown,
  env: Readonly<Record<string, string | undefined>>,
): ParsedHookSession {
  if (harness === "claude-code") {
    const parsed = ClaudeHookSchema.parse(input);
    return {
      harness,
      sessionId: parsed.session_id,
      sessionFile: nonEmpty(parsed.transcript_path),
      model: nonEmpty(parsed.model) ?? nonEmpty(env["AGENT_MODEL"]),
      effort: nonEmpty(parsed.effort) ?? detectEffort(env),
      cwd: nonEmpty(parsed.cwd),
      reason: nonEmpty(parsed.reason),
    };
  }
  if (harness === "cursor") {
    const parsed = CursorHookSchema.parse(input);
    return {
      harness,
      sessionId: parsed.conversation_id,
      sessionFile: undefined,
      model: nonEmpty(parsed.model) ?? nonEmpty(env["AGENT_MODEL"]),
      effort: detectEffort(env),
      cwd: nonEmpty(parsed.tool_input.working_directory),
      reason: nonEmpty(parsed.reason),
    };
  }
  const parsed = CodexHookSchema.parse(input);
  const sessionId =
    parsed.thread_id ?? parsed.session_id ?? nonEmpty(env["CODEX_THREAD_ID"]);
  if (sessionId === undefined) {
    throw new Error("Codex identity hook requires thread_id or session_id");
  }
  return {
    harness,
    sessionId,
    sessionFile:
      nonEmpty(parsed.rollout_path ?? undefined) ??
      nonEmpty(parsed.transcript_path ?? undefined) ??
      nonEmpty(env["CODEX_ROLLOUT_PATH"]),
    model: nonEmpty(parsed.model) ?? nonEmpty(env["AGENT_MODEL"]),
    effort: nonEmpty(parsed.effort) ?? detectEffort(env),
    cwd: nonEmpty(parsed.cwd),
    reason: nonEmpty(parsed.reason),
  };
}

type EndSessionInfo = {
  readonly agentKey: string;
  readonly sessionId: string;
  readonly reason: string | undefined;
};

function parseClaudeEnd(
  input: unknown,
  env: Readonly<Record<string, string | undefined>>,
): EndSessionInfo {
  const parsed = ClaudeHookSchema.safeParse(input);
  const sessionId = parsed.success
    ? parsed.data.session_id
    : nonEmpty(env["CLAUDE_CODE_SESSION_ID"]);
  if (sessionId === undefined)
    throw new Error("Claude end hook requires session_id");
  return {
    agentKey: `claude-code:${sessionId}`,
    sessionId,
    reason: parsed.success ? nonEmpty(parsed.data.reason) : undefined,
  };
}

function parseCursorEnd(
  input: unknown,
  env: Readonly<Record<string, string | undefined>>,
): EndSessionInfo {
  const parsed = CursorEndSchema.safeParse(input);
  const sessionId = parsed.success
    ? parsed.data.conversation_id
    : nonEmpty(env["CURSOR_CONVERSATION_ID"]);
  if (sessionId === undefined) {
    throw new Error("Cursor end hook requires conversation_id");
  }
  return {
    agentKey: `cursor:${sessionId}`,
    sessionId,
    reason: parsed.success ? nonEmpty(parsed.data.reason) : undefined,
  };
}

function parseCodexEnd(
  input: unknown,
  env: Readonly<Record<string, string | undefined>>,
): EndSessionInfo {
  const parsed = CodexHookSchema.safeParse(input);
  const fromPayload = parsed.success
    ? (parsed.data.thread_id ?? parsed.data.session_id)
    : undefined;
  const sessionId = fromPayload ?? nonEmpty(env["CODEX_THREAD_ID"]);
  if (sessionId === undefined) {
    throw new Error("Codex end hook requires thread_id or session_id");
  }
  return {
    agentKey: `codex:${sessionId}`,
    sessionId,
    reason: parsed.success ? nonEmpty(parsed.data.reason) : undefined,
  };
}

function parseEndSession(
  harness: SupportedHarness,
  input: unknown,
  env: Readonly<Record<string, string | undefined>>,
): EndSessionInfo {
  if (harness === "claude-code") return parseClaudeEnd(input, env);
  if (harness === "cursor") return parseCursorEnd(input, env);
  return parseCodexEnd(input, env);
}

export function buildStateRecord(
  session: ParsedHookSession,
  env: Readonly<Record<string, string | undefined>>,
  host: string,
  nowIso: string,
): LocalSessionRecord {
  const extras = compactRecord({
    harnessVersion: detectHarnessVersion(env),
    model: session.model,
    effort: session.effort,
    sessionFile: session.sessionFile,
    cwd: session.cwd,
    machineId: nonEmpty(env["AGENT_MACHINE_ID"]) ?? tryMachineId(host),
    launchId: nonEmpty(env["AGENT_LAUNCH_ID"]),
    hcTerminal: nonEmpty(env["HC_TERMINAL_ID"]),
    hcAddress: nonEmpty(env["HC_ADDRESS"]),
    herdrCoreId: nonEmpty(env["HERDR_CORE_ID"]) ?? nonEmpty(env["HC_CORE_ID"]),
    plan: nonEmpty(env["AGENT_PLAN"]) ?? nonEmpty(env["TRACKER_ACTOR_PLAN"]),
    parentKey: session.parentKey,
  });
  return {
    agentKey: `${session.harness}:${session.sessionId}`,
    harness: session.harness,
    sessionId: session.sessionId,
    hostname: host,
    startedAt: nowIso,
    updatedAt: nowIso,
    ...extras,
  };
}

async function applyHarnessExports(
  harness: SupportedHarness,
  input: unknown,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<Record<string, unknown>> {
  if (harness === "cursor") return cursorIdentityInput(input);
  if (harness === "claude-code") {
    const destination = environment["CLAUDE_ENV_FILE"];
    if (destination === undefined || destination === "") {
      throw new Error("SessionStart did not provide CLAUDE_ENV_FILE");
    }
    await appendFile(destination, claudeIdentityExports(input));
    return {};
  }
  const exportsText = codexIdentityExports(input);
  const destination = nonEmpty(environment["CODEX_ENV_FILE"]);
  if (destination !== undefined) await appendFile(destination, exportsText);
  return {};
}

async function registerStartSession(
  client: IdentityHookClient,
  record: LocalSessionRecord,
  nowIso: string,
): Promise<void> {
  const optionalFields = compactRecord({
    harnessVersion: record.harnessVersion,
    model: record.model,
    effort: record.effort,
    sessionFile: record.sessionFile,
    cwd: record.cwd,
    hostname: record.hostname,
    machineId: record.machineId,
    launchId: record.launchId,
    hcTerminal: record.hcTerminal,
    hcAddress: record.hcAddress,
    herdrCoreId: record.herdrCoreId,
    plan: record.plan,
    parentKey: record.parentKey,
  });
  try {
    await client.register(
      {
        agent: {
          key: record.agentKey,
          kind: "agent",
          name: record.harness,
          metadata: {
            harness: record.harness,
            sessionId: record.sessionId,
            ...optionalFields,
          },
        },
        status: "active",
        source: `identity-hook:${record.harness}`,
        observedAt: nowIso,
      },
      { timeoutMs: 2000 },
    );
  } catch {
    // Best-effort: hooks must never fail when packages/agents is offline.
  }
}

async function handleEndEvent(
  harness: SupportedHarness,
  input: unknown,
  environment: Readonly<Record<string, string | undefined>>,
  context: {
    readonly sessionsDir: string;
    readonly nowIso: string;
    readonly writeState: boolean;
    readonly client: IdentityHookClient | null | undefined;
  },
): Promise<Record<string, unknown>> {
  const ending = parseEndSession(harness, input, environment);
  if (context.writeState) {
    try {
      const fileKey = localSessionFileKey(
        environment,
        harness,
        ending.sessionId,
      );
      const current = await readLocalSessionRecord(
        context.sessionsDir,
        fileKey,
      );
      if (current?.agentKey === ending.agentKey) {
        await removeLocalSessionRecord(context.sessionsDir, fileKey);
      }
    } catch {
      // Best-effort cleanup.
    }
  }
  if (context.client !== undefined && context.client !== null) {
    try {
      await context.client.end(
        {
          agentKey: ending.agentKey,
          exitReason: ending.reason ?? "session_ended",
          endedAt: context.nowIso,
        },
        { timeoutMs: 2000 },
      );
    } catch {
      // Best-effort remote notification.
    }
  }
  return {};
}

export async function runIdentityHook(
  harnessRaw: string,
  input: unknown,
  environment: Readonly<Record<string, string | undefined>>,
  options: IdentityHookOptions = {},
): Promise<Record<string, unknown>> {
  if (
    harnessRaw !== "claude-code" &&
    harnessRaw !== "cursor" &&
    harnessRaw !== "codex"
  ) {
    throw new Error("Identity hook supports claude-code, cursor, or codex");
  }
  const nowIso = (options.now ?? (() => new Date()))().toISOString();
  const sessionsDir =
    options.sessionsDir ?? defaultAgentReporterPaths().sessionsDir;
  const writeState = options.writeState !== false;
  const kind = classifyIdentityEvent(input, options.event);

  if (kind === "subagent-start" || kind === "subagent-stop") {
    return runSubagentIdentity({
      harness: harnessRaw,
      kind,
      payload: input,
      environment,
      sessionsDir,
      hostname: options.hostname ?? os.hostname(),
      nowIso,
      client: options.client ?? null,
    });
  }

  if (kind === "session-end") {
    return handleEndEvent(harnessRaw, input, environment, {
      sessionsDir,
      nowIso,
      writeState,
      client: options.client,
    });
  }

  const output = await applyHarnessExports(harnessRaw, input, environment);
  const parsed = parseStartSession(harnessRaw, input, environment);
  const parentKey =
    parsed.harness === "codex"
      ? await codexParentKey({
          childThreadId: parsed.sessionId,
          transcriptPath: parsed.sessionFile,
          home: nonEmpty(environment["HOME"]) ?? os.homedir(),
        })
      : undefined;
  const session = parentKey === undefined ? parsed : { ...parsed, parentKey };
  const record = buildStateRecord(
    session,
    environment,
    options.hostname ?? os.hostname(),
    nowIso,
  );
  if (writeState) {
    try {
      await writeLocalSessionRecord(
        sessionsDir,
        localSessionFileKey(environment, session.harness, session.sessionId),
        record,
      );
    } catch {
      // Best-effort local state persistence.
    }
  }
  if (options.client !== undefined && options.client !== null) {
    await registerStartSession(options.client, record, nowIso);
  }
  return output;
}
