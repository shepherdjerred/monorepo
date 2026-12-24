import { readdir, readFile, readlink } from "node:fs/promises";
import nodePath from "node:path";
import { z } from "zod/v4";

const SCANS = 50;
const SCAN_INTERVAL_MS = 100;
/** A process that ended while it was read. */
const GONE = new Set(["EINVAL", "ENOENT", "ESRCH"]);
/** Processes of other users keep their directory private. */
const GONE_OR_PRIVATE = new Set([...GONE, "EACCES", "EPERM"]);

const ErrorCodeSchema = z.object({ code: z.string() });

function hasCode(error: unknown, codes: ReadonlySet<string>): boolean {
  const parsed = ErrorCodeSchema.safeParse(error);
  return parsed.success && codes.has(parsed.data.code);
}

async function usesCheckout(
  processDir: string,
  repoDir: string,
): Promise<boolean> {
  try {
    // The sandbox mounts the checkout for each of its processes. A process
    // cannot leave its sandbox, and this list needs no permission to read.
    const mounts = await readFile(`${processDir}/mountinfo`, "utf8");
    if (mounts.split(/\s/u).includes(repoDir)) return true;
  } catch (error) {
    if (hasCode(error, GONE)) return false;
    throw error;
  }
  try {
    const cwd = await readlink(`${processDir}/cwd`);
    return cwd === repoDir || cwd.startsWith(`${repoDir}/`);
  } catch (error) {
    if (hasCode(error, GONE_OR_PRIVATE)) return false;
    throw error;
  }
}

/** Kill what one scan finds, and return how many processes that was. */
async function killAgentProcesses(
  procDir: string,
  repoDir: string,
  kill: (pid: number) => void,
): Promise<number> {
  const entries = await readdir(procDir);
  const pids = entries
    .filter((name) => /^\d+$/u.test(name))
    .map(Number)
    .filter((pid) => pid !== process.pid);
  let found = 0;
  for (const pid of pids) {
    const processDir = nodePath.join(procDir, String(pid));
    if (!(await usesCheckout(processDir, repoDir))) continue;
    found += 1;
    try {
      kill(pid);
    } catch (error) {
      if (!hasCode(error, GONE)) throw error;
    }
  }
  return found;
}

/**
 * End every process that still uses an agent's checkout. A command can leave a
 * detached child behind, and nothing may change the files once they are read.
 * Other jobs share the worker's user, so the checkout identifies the process.
 */
export async function stopAgentProcesses(
  repoDir: string,
  procDir = "/proc",
  kill = (pid: number): void => {
    process.kill(pid, "SIGKILL");
  },
): Promise<void> {
  if (procDir === "/proc" && process.platform !== "linux") return;
  let cleanScans = 0;
  for (let scan = 0; scan < SCANS; scan += 1) {
    // A process can start another one during a scan, so one is not enough.
    if ((await killAgentProcesses(procDir, repoDir, kill)) === 0) {
      cleanScans += 1;
      if (cleanScans === 2) return;
    } else {
      cleanScans = 0;
      await Bun.sleep(SCAN_INTERVAL_MS);
    }
  }
  throw new Error("Processes of the remediation agent are still running");
}
