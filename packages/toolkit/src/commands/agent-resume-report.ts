import { appendFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  explicitSessionId,
  isInteractiveLaunch,
  resolveSession,
  runResumeReportLoop,
  supportsResume,
  writeToTerminal,
} from "#lib/agent/resume-report.ts";
import { required } from "./tracker/options.ts";

const POLL_MS = 5000;
const REFRESH_MS = 10 * 60 * 1000;

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function parsePid(raw: string | undefined): number {
  const pid = Number.parseInt(raw ?? "", 10);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error("--pid must be a positive integer");
  }
  return pid;
}

async function appendLog(file: string, line: string): Promise<void> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(file, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // A full disk or read-only home must never take the agent down.
  }
}

/**
 * `toolkit agent resume-report --pid PID --name WRAPPER [-- AGENT_ARGS...]`
 *
 * Runs beside an agent for its whole life (started by agent-exec). It exits
 * quietly outside a Herdr terminal, for one-shot launches, and for harnesses
 * without a resume command.
 */
export async function handleResumeReportSubcommand(
  args: string[],
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { pid: { type: "string" }, name: { type: "string" } },
  });
  const pid = parsePid(values.pid);
  const wrapperName = required(values.name, "--name");
  const token = Bun.env["OSC7577_TOKEN"];
  const terminal = Bun.env["HC_TERMINAL_ID"];
  if (
    process.platform === "win32" ||
    token === undefined ||
    token === "" ||
    terminal === undefined ||
    terminal === "" ||
    !supportsResume(wrapperName) ||
    !isInteractiveLaunch(positionals)
  ) {
    return;
  }
  const home = os.homedir();
  const cwd = process.cwd();
  const startedAtMs = Date.now();
  const explicitId = explicitSessionId(wrapperName, positionals);
  const logFile = path.join(
    home,
    ".local",
    "state",
    "agent-resume",
    `${terminal.replaceAll(/[^\w.-]+/gu, "_")}.log`,
  );
  await runResumeReportLoop(
    {
      pid,
      wrapperName,
      home,
      cwd,
      token,
      pollMs: POLL_MS,
      refreshMs: REFRESH_MS,
    },
    {
      nowMs: () => Date.now(),
      sleep: (ms) => Bun.sleep(ms),
      isAlive: processIsAlive,
      resolve: () =>
        resolveSession(wrapperName, {
          home,
          cwd,
          env: Bun.env,
          startedAtMs,
          explicitId,
        }),
      emit: writeToTerminal,
      log: (message) => appendLog(logFile, `pid=${String(pid)} ${message}`),
    },
  );
}
