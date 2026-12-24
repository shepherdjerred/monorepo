import { dlopen } from "bun:ffi";
import { GATEWAY_KEY_VARIABLE_PREFIX } from "@shepherdjerred/llm-policy/workloads";
import { takenGatewayKeys } from "@shepherdjerred/llm-runtime/gateway-workloads";
import { providerSubprocessCommand } from "#shared/agent/agent-subprocess-identity.ts";

const PR_SET_DUMPABLE = 4;

/** Prints `ready`, then each given pid whose environment shows a workload key. */
const PROBE = `echo ready; for pid in "$@"; do grep -aq ${GATEWAY_KEY_VARIABLE_PREFIX} "/proc/$pid/environ" && echo "$pid"; done; exit 0`;

/** Close `/proc/<pid>` and ptrace to every process that lacks CAP_SYS_PTRACE. */
function makeUndumpable(): void {
  const libc = dlopen("libc.so.6", {
    prctl: { args: ["i32", "u64", "u64", "u64", "u64"], returns: "i32" },
  });
  try {
    if (libc.symbols.prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) !== 0) {
      throw new Error("prctl(PR_SET_DUMPABLE) failed");
    }
  } finally {
    libc.close();
  }
}

/** This process and everything above it, which carry the same environment. */
export async function processAncestry(
  pid: number,
  readStatus: (pid: number) => Promise<string>,
): Promise<number[]> {
  const ancestry: number[] = [];
  for (let current = pid; current > 0;) {
    ancestry.push(current);
    const parent = /^PPid:\s+(\d+)$/mu.exec(await readStatus(current))?.[1];
    if (parent === undefined) {
      throw new Error(`Cannot find the parent of process ${String(current)}`);
    }
    current = Number(parent);
  }
  return ancestry;
}

function runProbe(pids: readonly number[]): string {
  const probe = Bun.spawnSync(
    providerSubprocessCommand([
      "sh",
      "-c",
      PROBE,
      "probe",
      ...pids.map(String),
    ]),
    { env: { PATH: Bun.env["PATH"] }, windowsHide: true },
  );
  return probe.stdout.toString();
}

/** Ask a child, under the identity that agents get, what it can read. */
export function assertEnvironmentsHidden(
  pids: readonly number[],
  probe: (pids: readonly number[]) => string = runProbe,
): void {
  const [ready, ...exposed] = probe(pids).trim().split("\n");
  if (ready !== "ready") {
    throw new Error(
      "Could not check whether child processes can read this worker's gateway keys",
    );
  }
  if (exposed.length > 0) {
    throw new Error(
      `Child processes can read gateway keys from /proc/${exposed.join(", /proc/")}. Give this worker a single key until that is closed.`,
    );
  }
}

/**
 * Taking the keys out of the environment stops inheritance, but `/proc` still
 * shows the values that a process started with. Agents and the code they write
 * can run as the worker's own user, so close this process to them, and refuse
 * to start if they can still read a key here or in a parent process.
 */
export async function hideWorkerEnvironment(): Promise<void> {
  if (process.platform !== "linux" || takenGatewayKeys().length === 0) return;
  makeUndumpable();
  assertEnvironmentsHidden(
    await processAncestry(process.pid, (pid) =>
      Bun.file(`/proc/${String(pid)}/status`).text(),
    ),
  );
}
