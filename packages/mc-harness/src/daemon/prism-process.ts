import { findPidsByCommandLine } from "#protocol/process-lookup.ts";

/** The session path is unique; verify `-Dstorm.client.session=<bootstrapPath>` before signaling. */
export function findSessionPids(bootstrapPath: string): number[] {
  return findPidsByCommandLine(`-Dstorm.client.session=${bootstrapPath}`);
}

function normalizeFoundPids(
  found: number | readonly number[] | undefined,
): number[] {
  if (found === undefined) return [];
  return typeof found === "number" ? [found] : [...found];
}

function signalIgnoreGone(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
      throw error;
  }
}

const defaultControls = {
  find: findSessionPids,
  signal: signalIgnoreGone,
};

export async function stopPrism(
  bootstrapPath: string,
  grace: number,
  controls: {
    find: (path: string) => number | readonly number[] | undefined;
    signal: (pid: number, signal: NodeJS.Signals) => void;
  } = defaultControls,
): Promise<void> {
  const { find, signal: sendSignal } = controls;
  const initial = normalizeFoundPids(find(bootstrapPath));
  if (initial.length === 0) return;
  for (const signal of [undefined, "SIGTERM", "SIGKILL"] as const) {
    const active = normalizeFoundPids(find(bootstrapPath));
    if (active.length === 0) return;
    if (signal !== undefined) {
      for (const pid of active) {
        sendSignal(pid, signal);
      }
    }
    const deadline = Date.now() + grace;
    while (Date.now() < deadline) {
      if (normalizeFoundPids(find(bootstrapPath)).length === 0) return;
      await Bun.sleep(100);
    }
  }
  const survivors = normalizeFoundPids(find(bootstrapPath));
  if (survivors.length > 0) {
    throw new Error(
      `Controlled client process ${survivors.map(String).join(", ")} did not exit`,
    );
  }
}
