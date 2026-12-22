import {
  isProcessAliveByKillZero,
  readSingleProcessStart,
} from "#lib/tend/process-probe.ts";
import { processStartsMatch } from "#lib/tend/process-start.ts";
import type { CommandRunner, OsProcessEntry } from "#lib/tend/types.ts";

export type ProcessSignaler = {
  readonly kill: (pid: number, signal: "SIGTERM" | "SIGKILL") => void;
  readonly isAlive: (pid: number) => boolean;
  readonly readStart: (pid: number) => Promise<string | undefined>;
  readonly sleep: (ms: number) => Promise<void>;
};

export function createDefaultSignaler(
  runner: CommandRunner,
  platform: NodeJS.Platform,
): ProcessSignaler {
  return {
    kill: (pid, signal) => {
      process.kill(pid, signal);
    },
    isAlive: isProcessAliveByKillZero,
    readStart: (pid) => readSingleProcessStart(pid, { runner, platform }),
    sleep: (ms) => Bun.sleep(ms),
  };
}

function trySendSignal(
  pid: number,
  signal: "SIGTERM" | "SIGKILL",
  signaler: ProcessSignaler,
): { readonly ok: boolean; readonly detail?: string | undefined } {
  try {
    signaler.kill(pid, signal);
    return { ok: true };
  } catch (error: unknown) {
    if (!signaler.isAlive(pid)) {
      return { ok: true };
    }
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function waitForExit(
  pid: number,
  signaler: ProcessSignaler,
): Promise<boolean> {
  for (let step = 0; step < 10; step += 1) {
    if (!signaler.isAlive(pid)) {
      return true;
    }
    await signaler.sleep(200);
  }
  return !signaler.isAlive(pid);
}

export async function terminateVerifiedProcess(
  proc: OsProcessEntry,
  signaler: ProcessSignaler,
): Promise<{ readonly ok: boolean; readonly detail?: string | undefined }> {
  const currentStart = await signaler.readStart(proc.pid);
  if (currentStart === undefined) {
    return { ok: true, detail: "already exited" };
  }
  if (!processStartsMatch(currentStart, proc.processStart)) {
    return {
      ok: false,
      detail: `refused signal: pid ${String(proc.pid)} start time changed`,
    };
  }

  const termOutcome = trySendSignal(proc.pid, "SIGTERM", signaler);
  if (!termOutcome.ok || (await waitForExit(proc.pid, signaler))) {
    return termOutcome;
  }

  const recheckStart = await signaler.readStart(proc.pid);
  return recheckStart !== undefined &&
    processStartsMatch(recheckStart, proc.processStart)
    ? trySendSignal(proc.pid, "SIGKILL", signaler)
    : { ok: true };
}
