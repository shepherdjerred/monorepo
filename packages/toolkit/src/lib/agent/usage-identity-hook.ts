import os from "node:os";
import { z } from "zod";
import {
  buildStateRecord,
  parseStartSession,
  SessionSchema,
  type IdentityHookEvent,
  type ParsedHookSession,
} from "./identity-hook.ts";
import {
  defaultAgentReporterPaths,
  readLocalSessionRecord,
  removeLocalSessionRecord,
  writeLocalSessionRecord,
} from "./state.ts";
import { LocalTerminalIdSchema } from "./usage-types.ts";

const CursorObservationSchema = z.object({
  conversation_id: SessionSchema,
  parent_agent_id: z.string().nullish(),
  model: z.string().nullish(),
  model_params: z
    .array(z.object({ id: z.string(), value: z.unknown() }))
    .nullish(),
});

function nonEmpty(value: string | null | undefined): string | undefined {
  const text = value?.trim();
  return text === "" ? undefined : text;
}

function parseCursorObservation(input: unknown): ParsedHookSession | undefined {
  const parsed = CursorObservationSchema.safeParse(input);
  if (
    !parsed.success ||
    nonEmpty(parsed.data.parent_agent_id) !== undefined ||
    parsed.data.conversation_id === "empty-state-draft"
  ) {
    return undefined;
  }
  const effort = parsed.data.model_params?.find(
    (parameter) => parameter.id === "effort",
  )?.value;
  return {
    harness: "cursor",
    sessionId: parsed.data.conversation_id,
    model: nonEmpty(parsed.data.model),
    effort: typeof effort === "string" ? nonEmpty(effort) : undefined,
    sessionFile: undefined,
    cwd: undefined,
    reason: undefined,
  };
}

export async function runLocalUsageHook(
  harness: string,
  input: unknown,
  environment: Readonly<Record<string, string | undefined>>,
  options: { event?: IdentityHookEvent; sessionsDir?: string } = {},
): Promise<void> {
  if (
    harness !== "cursor" &&
    harness !== "codex" &&
    harness !== "claude-code"
  ) {
    throw new Error("Local usage hooks support claude-code, cursor, or codex");
  }
  const terminal = LocalTerminalIdSchema.safeParse(
    environment["HC_TERMINAL_ID"],
  );
  const launchId = nonEmpty(environment["AGENT_LAUNCH_ID"]);
  if (launchId === undefined || !terminal.success) return;
  const session =
    harness === "cursor"
      ? parseCursorObservation(input)
      : parseStartSession(harness, input, environment);
  if (session === undefined) return;
  const sessionsDir =
    options.sessionsDir ?? defaultAgentReporterPaths().sessionsDir;
  if (options.event === "end") {
    const current = await readLocalSessionRecord(sessionsDir, terminal.data);
    if (
      current?.agentKey === `${harness}:${session.sessionId}` &&
      current.launchId === launchId
    ) {
      await removeLocalSessionRecord(sessionsDir, terminal.data);
    }
    return;
  }
  const record = buildStateRecord(
    session,
    environment,
    os.hostname(),
    new Date().toISOString(),
  );
  if (harness === "cursor") {
    if (session.model !== undefined) record.modelSource = "live";
    if (session.effort !== undefined) record.effortSource = "live";
  }
  await writeLocalSessionRecord(sessionsDir, terminal.data, record);
}
