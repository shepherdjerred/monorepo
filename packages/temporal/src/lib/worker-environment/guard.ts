import { dlopen } from "bun:ffi";
import { readFileSync } from "node:fs";
import { providerSubprocessCommand } from "#shared/agent/agent-subprocess-identity.ts";
import type { WorkerRole } from "#shared/infra/worker-role.ts";

const PR_SET_DUMPABLE = 4;

/**
 * Every worker needs this to start, so it marks the worker's environment
 * whatever else that environment holds.
 */
const MARKER = "TEMPORAL_WORKER_ROLE";

/**
 * Prints `ready` once it has found the marker in its own environment, then each
 * given pid whose environment also shows it.
 */
const PROBE = `shows() { grep -aq ${MARKER}= "/proc/$1/environ"; }; shows self && echo ready; for pid in "$@"; do shows "$pid" && echo "$pid"; done; exit 0`;

/**
 * These roles log a failed check and continue, because they roll back the
 * others.
 */
const REPORT_ONLY_ROLES = new Set<WorkerRole>([
  "delivery",
  "delivery-platform",
  "delivery-workflows",
]);

/**
 * Maintenance runs as root by design, because it prunes caches that root
 * writes. Its children are root too, so the check could never pass, and it is not
 * run. That is safe only because its environment holds no secret, which the
 * homelab fleet policy tests require of its manifest. The process still closes
 * its own environment, and a failure to do so is reported.
 */
export function checkMode(
  role: WorkerRole,
  namespace: string,
): "unchecked" | "report" | "require" {
  if (role === "maintenance") return "unchecked";
  return namespace === "dev" || REPORT_ONLY_ROLES.has(role)
    ? "report"
    : "require";
}

/** Close this process's environment and memory to other unprivileged processes. */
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

/** This process and everything above it, which can carry the same environment. */
export function processAncestry(
  pid: number,
  readStatus: (pid: number) => string,
): number[] {
  const ancestry: number[] = [];
  for (let current = pid; current > 0;) {
    ancestry.push(current);
    const parent = /^PPid:\s+(\d+)$/mu.exec(readStatus(current))?.[1];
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
    { env: { PATH: Bun.env["PATH"], [MARKER]: "probe" }, windowsHide: true },
  );
  return probe.stdout.toString();
}

/** Ask a child, under the identity that agents get, what it can read. */
export function assertEnvironmentPrivate(
  pids: readonly number[],
  probe: (pids: readonly number[]) => string = runProbe,
): void {
  const [ready, ...visible] = probe(pids).trim().split("\n");
  if (ready !== "ready") {
    throw new Error(
      "Could not check that this worker's environment is private to it",
    );
  }
  if (visible.length > 0) {
    throw new Error(
      `This worker's environment is visible to its child processes through process ${visible.join(", ")}`,
    );
  }
}

function checkEnvironmentPrivate(): void {
  assertEnvironmentPrivate(
    processAncestry(process.pid, (pid) =>
      readFileSync(`/proc/${String(pid)}/status`, "utf8"),
    ),
  );
}

/**
 * Keep the worker's environment private to the worker process, and prove it
 * from a child before any other module runs. The image does the same for tini,
 * which starts with the same environment.
 *
 * It is synchronous on purpose: while a module awaits at its top level, Bun
 * already runs the imports that come after it.
 */
export function keepEnvironmentPrivate(
  role: WorkerRole,
  namespace: string,
  {
    platform = process.platform,
    close = makeUndumpable,
    check = checkEnvironmentPrivate,
  }: { platform?: string; close?: () => void; check?: () => void } = {},
): void {
  if (platform !== "linux") return;
  const mode = checkMode(role, namespace);
  try {
    close();
    if (mode !== "unchecked") check();
  } catch (error) {
    if (mode === "require") throw error;
    console.error(
      JSON.stringify({
        level: "error",
        msg: "Worker environment check failed; continuing because this worker only reports it",
        module: "worker-environment",
        role,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
