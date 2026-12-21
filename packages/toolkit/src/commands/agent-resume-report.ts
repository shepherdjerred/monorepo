import { appendFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  explicitSessionId,
  isInteractiveLaunch,
  supportsResume,
} from "#lib/agent/resume-command.ts";
import {
  resolveSession,
  runResumeReportLoop,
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
 * Runs beside an agent for its whole life. The Windows PowerShell wrapper
 * passes launch arguments as a JSON array on stdin and owns the reporter's
 * lifetime. On Unix the agent itself is the resume record's owner.
 */
export async function handleResumeReportSubcommand(
  args: string[],
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      pid: { type: "string" },
      name: { type: "string" },
      "windows-wrapper": { type: "boolean" },
    },
  });
  const pid = parsePid(values.pid);
  const wrapperName = required(values.name, "--name");
  const token = Bun.env["OSC7577_TOKEN"];
  const terminal = Bun.env["HC_TERMINAL_ID"];
  const windows = process.platform === "win32";
  if (
    token === undefined ||
    token === "" ||
    terminal === undefined ||
    terminal === "" ||
    windows !== (values["windows-wrapper"] === true) ||
    !supportsResume(wrapperName)
  ) {
    return;
  }
  const startedAtMs = Date.now();
  const agentArgs = windows
    ? z.array(z.string()).parse(await Bun.stdin.json())
    : positionals;
  if (!isInteractiveLaunch(agentArgs)) return;
  const home = os.homedir();
  const cwd = process.cwd();
  const explicitId = explicitSessionId(wrapperName, agentArgs);
  const logFile = path.join(
    home,
    ".local",
    "state",
    "agent-resume",
    `${terminal.replaceAll(/[^\w.-]+/gu, "_")}.log`,
  );
  await runResumeReportLoop(
    {
      // The wrapper may return to a live shell. Owning the record with the
      // reporter means the wrapper's finally block retires it on agent exit.
      pid: windows ? process.pid : pid,
      wrapperName,
      home,
      cwd,
      token,
      pollMs: POLL_MS,
      refreshMs: REFRESH_MS,
      ...(windows
        ? { windows: { safeMode: Bun.env["AGENT_SAFE"] === "1" } }
        : {}),
    },
    {
      nowMs: () => Date.now(),
      sleep: (ms) => Bun.sleep(ms),
      isAlive: () => processIsAlive(pid),
      resolve: () =>
        resolveSession(wrapperName, {
          home,
          cwd,
          env: Bun.env,
          startedAtMs,
          explicitId,
          pid,
        }),
      emit: writeToTerminal,
      log: (message) => appendLog(logFile, `pid=${String(pid)} ${message}`),
    },
  );
}
