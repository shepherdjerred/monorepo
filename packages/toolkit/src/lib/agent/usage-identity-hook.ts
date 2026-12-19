import os from "node:os";
import {
  buildStateRecord,
  parseStartSession,
  type IdentityHookEvent,
} from "./identity-hook.ts";
import {
  defaultAgentReporterPaths,
  readLocalSessionRecord,
  removeLocalSessionRecord,
  writeLocalSessionRecord,
} from "./state.ts";
import { LocalTerminalIdSchema } from "./usage-types.ts";

function nonEmpty(value: string | null | undefined): string | undefined {
  const text = value?.trim();
  return text === "" ? undefined : text;
}

export async function runLocalUsageHook(
  harness: string,
  input: unknown,
  environment: Readonly<Record<string, string | undefined>>,
  options: { event?: IdentityHookEvent; sessionsDir?: string } = {},
): Promise<void> {
  if (harness !== "codex" && harness !== "claude-code") {
    throw new Error("Local usage hooks support claude-code or codex");
  }
  const terminal = LocalTerminalIdSchema.safeParse(
    environment["HC_TERMINAL_ID"],
  );
  const launchId = nonEmpty(environment["AGENT_LAUNCH_ID"]);
  if (launchId === undefined || !terminal.success) return;
  const session = parseStartSession(harness, input, environment);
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
  await writeLocalSessionRecord(sessionsDir, terminal.data, record);
}
