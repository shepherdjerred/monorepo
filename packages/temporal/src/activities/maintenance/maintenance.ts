import { Context } from "@temporalio/activity";
import { z } from "zod";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import {
  maintenanceLastSuccessTimestampSeconds,
  maintenanceRunsTotal,
  turboCacheCleanupEntriesTotal,
} from "#observability/metrics.ts";
import { log } from "#observability/log.ts";
import {
  buildMaintenanceCommand,
  requiredSecretFile,
  type MaintenanceCommand,
  type MaintenanceKind,
} from "./commands/maintenance-commands.ts";

const HEARTBEAT_INTERVAL_MS = 15_000;
const OUTPUT_TAIL_LINES = 20;
const OUTPUT_TAIL_CHARS = 8192;
const CANCELLATION_GRACE_PERIOD_MS = 1000;
export const TURBO_CACHE_CLEAN_ACTIVITY = "turbo-cache-clean";
export const TURBO_CACHE_CLEAN_URL =
  "http://ci-cache.ci-cache.svc.cluster.local:7380/v8/clean";
export const TURBO_CACHE_SLUGS = ["monorepo", "monorepo-pull-request"] as const;
const TurboCacheCleanResponseSchema = z.object({
  deleted: z.number().int().nonnegative(),
  scanned: z.number().int().nonnegative(),
});

export type TurboCacheCleanResult = z.infer<
  typeof TurboCacheCleanResponseSchema
>;
export type MaintenanceFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type MaintenanceCommandHooks = {
  heartbeat: (payload: Record<string, unknown>) => void;
  cancellationSignal?: AbortSignal;
  onCancellation: () => void;
  heartbeatIntervalMs?: number;
};

export type MaintenanceCommandRunner = (
  command: MaintenanceCommand,
  hooks: MaintenanceCommandHooks,
) => Promise<number>;

export function maintenanceActivityHooks(): MaintenanceCommandHooks {
  const context = Context.current();

  const hooks: MaintenanceCommandHooks = {
    heartbeat: (payload) => {
      context.heartbeat(payload);
    },
    onCancellation: () => {
      // The subprocess runner owns cancellation termination.
    },
  };
  hooks.cancellationSignal = context.cancellationSignal;
  return hooks;
}

function redact(text: string, secretValues: readonly string[]): string {
  return secretValues.reduce(
    (redacted, secret) =>
      secret === "" ? redacted : redacted.replaceAll(secret, "<redacted>"),
    text,
  );
}

function appendOutputTail(tail: string[], line: string): void {
  tail.push(line);
  while (tail.length > OUTPUT_TAIL_LINES) {
    tail.shift();
  }
  while (tail.join("\n").length > OUTPUT_TAIL_CHARS) {
    tail.shift();
  }
}

/**
 * How a subprocess stream is consumed:
 *
 * - `log` — every line is redacted and streamed to the worker logs, and only a
 *   bounded tail is retained for error messages. This is the right mode for
 *   long-running maintenance jobs whose output is operational noise.
 * - `capture` — the redacted output is retained in full and returned to the
 *   caller (nothing is streamed to the logs line-by-line, which would flood
 *   Loki with a machine-readable payload). This is the mode for commands whose
 *   stdout IS the result, e.g. a `--format json` scanner.
 */
type StreamMode = "log" | "capture";

type StreamOutcome = {
  tail: string;
  /** Complete redacted output; empty string in `log` mode. */
  captured: string;
};

async function streamMaintenanceOutput(
  stream: ReadableStream<Uint8Array>,
  streamName: "stdout" | "stderr",
  command: MaintenanceCommand,
  mode: StreamMode,
): Promise<StreamOutcome> {
  const decoder = new TextDecoder();
  const tail: string[] = [];
  const captured: string[] = [];
  const consumeLine = (line: string): void => {
    const redacted = redact(line, command.secretValues);
    appendOutputTail(tail, redacted);
    if (mode === "capture") {
      captured.push(redacted);
      return;
    }
    log("info", "Maintenance subprocess output", {
      maintenanceKind: command.kind,
      stream: streamName,
      line: redacted,
    });
  };
  let pending = "";
  for await (const value of stream) {
    pending += decoder.decode(value, { stream: true });
    const lastNewline = pending.lastIndexOf("\n");
    if (lastNewline === -1) {
      continue;
    }
    const completeLines = pending.slice(0, lastNewline).split("\n");
    pending = pending.slice(lastNewline + 1);
    for (const line of completeLines) {
      consumeLine(line.replace(/\r$/, ""));
    }
  }
  pending += decoder.decode();
  if (pending !== "") {
    consumeLine(pending);
  }
  return { tail: tail.join("\n"), captured: captured.join("\n") };
}

type MaintenanceSubprocessOutcome = {
  exitCode: number;
  stdout: StreamOutcome;
  stderr: StreamOutcome;
};

/**
 * Shared subprocess core: heartbeats, process-group cancellation
 * (SIGTERM → SIGKILL), and redacted output handling live here exactly once.
 * Callers decide what a non-zero exit means; this function only reports it.
 */
async function runMaintenanceSubprocess(
  command: MaintenanceCommand,
  hooks: MaintenanceCommandHooks,
  stdoutMode: StreamMode,
): Promise<MaintenanceSubprocessOutcome> {
  const childEnv = command.env;
  const subprocess = Bun.spawn([...command.command], {
    cwd: command.cwd,
    env: childEnv,
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
    windowsHide: true,
  });
  const startedAt = Date.now();
  let cancellationTimer: ReturnType<typeof setTimeout> | undefined;
  const signalProcessGroup = (signal: "SIGKILL" | "SIGTERM"): void => {
    try {
      globalThis.process.kill(-subprocess.pid, signal);
    } catch {
      subprocess.kill(signal);
    }
  };
  const abort = (): void => {
    hooks.onCancellation();
    signalProcessGroup("SIGTERM");
    cancellationTimer = setTimeout(() => {
      signalProcessGroup("SIGKILL");
    }, CANCELLATION_GRACE_PERIOD_MS);
  };
  hooks.cancellationSignal?.addEventListener("abort", abort, { once: true });
  if (hooks.cancellationSignal?.aborted === true) {
    abort();
  }

  const result = await withActivityHeartbeat(
    {
      intervalMs: hooks.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS,
      heartbeat: () => {
        hooks.heartbeat({
          kind: command.kind,
          elapsedMs: Date.now() - startedAt,
        });
      },
    },
    async () => {
      try {
        return await Promise.all([
          streamMaintenanceOutput(
            subprocess.stdout,
            "stdout",
            command,
            stdoutMode,
          ),
          streamMaintenanceOutput(subprocess.stderr, "stderr", command, "log"),
          subprocess.exited,
        ]);
      } finally {
        if (cancellationTimer !== undefined) {
          clearTimeout(cancellationTimer);
        }
        hooks.cancellationSignal?.removeEventListener("abort", abort);
      }
    },
  );

  if (hooks.cancellationSignal?.aborted === true) {
    hooks.cancellationSignal.throwIfAborted();
  }

  const [stdout, stderr, exitCode] = result;
  return { exitCode, stdout, stderr };
}

function throwOnMaintenanceExit(
  command: MaintenanceCommand,
  outcome: MaintenanceSubprocessOutcome,
): void {
  const detail = [outcome.stdout.tail, outcome.stderr.tail]
    .filter((output) => output !== "")
    .join("\n");
  throw new Error(
    `${command.kind} command exited ${String(outcome.exitCode)}${detail === "" ? "" : `: ${detail}`}`,
  );
}

export const spawnMaintenanceCommand: MaintenanceCommandRunner = async (
  command,
  hooks,
) => {
  const outcome = await runMaintenanceSubprocess(command, hooks, "log");
  if (outcome.exitCode !== 0) {
    throwOnMaintenanceExit(command, outcome);
  }
  return outcome.exitCode;
};

export type MaintenanceCaptureResult = {
  exitCode: number;
  /** Complete redacted stdout — the command's machine-readable result. */
  stdout: string;
};

/**
 * Variant of {@link spawnMaintenanceCommand} for commands whose stdout is the
 * result (e.g. `--format json` scanners): stdout is captured in full and
 * returned instead of being streamed to the logs, while stderr keeps the
 * ordinary log-and-tail behavior. Heartbeats, cancellation, and redaction are
 * the same shared implementation — do not fork this into a bare `Bun.spawn`.
 *
 * `acceptedExitCodes` exists for scanners that reserve a non-zero exit for
 * "findings present" (e.g. lychee exits 2 when links are broken); every other
 * exit still fails fast with the bounded output tails.
 */
export async function spawnMaintenanceCommandCapturingStdout(
  command: MaintenanceCommand,
  hooks: MaintenanceCommandHooks,
  options: { acceptedExitCodes?: readonly number[] } = {},
): Promise<MaintenanceCaptureResult> {
  const acceptedExitCodes = options.acceptedExitCodes ?? [0];
  const outcome = await runMaintenanceSubprocess(command, hooks, "capture");
  if (!acceptedExitCodes.includes(outcome.exitCode)) {
    throwOnMaintenanceExit(command, outcome);
  }
  return { exitCode: outcome.exitCode, stdout: outcome.stdout.captured };
}

export async function executeMaintenance(
  kind: MaintenanceKind,
  runner: MaintenanceCommandRunner = spawnMaintenanceCommand,
  hooks: MaintenanceCommandHooks = maintenanceActivityHooks(),
): Promise<void> {
  const command = await buildMaintenanceCommand(kind);
  try {
    const exitCode = await runner(command, hooks);
    if (exitCode !== 0) {
      throw new Error(`${kind} command exited ${String(exitCode)}`);
    }
    maintenanceLastSuccessTimestampSeconds.set(
      { maintenance_job: kind },
      Date.now() / 1000,
    );
    maintenanceRunsTotal.inc({
      maintenance_job: kind,
      outcome: "success",
    });
  } catch (error: unknown) {
    maintenanceRunsTotal.inc({
      maintenance_job: kind,
      outcome: "failure",
    });
    throw error;
  }
}

export async function cleanTurboCache(
  fetcher: MaintenanceFetch = fetch,
  cancellationSignal?: AbortSignal,
): Promise<TurboCacheCleanResult> {
  const token = await requiredSecretFile("TURBO_CACHE_TOKEN_FILE");
  const baseUrl = Bun.env["TURBO_CACHE_CLEAN_URL"] ?? TURBO_CACHE_CLEAN_URL;
  const signal = cancellationSignal ?? Context.current().cancellationSignal;

  try {
    let deleted = 0;
    let scanned = 0;
    for (const slug of TURBO_CACHE_SLUGS) {
      const url = new URL(baseUrl);
      url.searchParams.set("slug", slug);
      // Days. 14, not 30: at the observed ~13 GiB/day ingest a 30-day window's
      // steady state (~390 GiB) exceeds even the 512 GiB PVC's comfort zone, and
      // CI cache hits older than two weeks are vanishingly rare
      // (PVCProjectedFullWithin14Days, 2026-08-28).
      url.searchParams.set("olderThan", "14");
      const response = await fetcher(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });
      if (!response.ok) {
        throw new Error(
          `Turbo cache cleanup for ${slug} failed with HTTP ${String(response.status)}`,
        );
      }
      const slugResult = TurboCacheCleanResponseSchema.parse(
        JSON.parse(await response.text()),
      );
      deleted += slugResult.deleted;
      scanned += slugResult.scanned;
    }
    const result = { deleted, scanned };
    maintenanceLastSuccessTimestampSeconds.set(
      { maintenance_job: TURBO_CACHE_CLEAN_ACTIVITY },
      Date.now() / 1000,
    );
    maintenanceRunsTotal.inc({
      maintenance_job: TURBO_CACHE_CLEAN_ACTIVITY,
      outcome: "success",
    });
    turboCacheCleanupEntriesTotal.inc({ result: "deleted" }, result.deleted);
    turboCacheCleanupEntriesTotal.inc({ result: "scanned" }, result.scanned);
    log("info", "Turbo cache cleanup completed", result);
    return result;
  } catch (error: unknown) {
    maintenanceRunsTotal.inc({
      maintenance_job: TURBO_CACHE_CLEAN_ACTIVITY,
      outcome: "failure",
    });
    throw error;
  }
}

export type MaintenanceActivities = typeof maintenanceActivities;

export const maintenanceActivities = {
  async runKometa(): Promise<void> {
    await executeMaintenance("kometa");
  },
  async runBunCacheGc(): Promise<void> {
    await executeMaintenance("ci-bun-cache-gc");
    await executeMaintenance("ci-source-cache-gc");
  },
  async runUvCachePrune(): Promise<void> {
    await executeMaintenance("ci-uv-cache-prune");
    await executeMaintenance("ci-tool-cache-prune");
  },
  async runTrivyDbRefresh(): Promise<void> {
    await executeMaintenance("ci-trivy-db-refresh");
  },
  async runTurboCacheClean(): Promise<TurboCacheCleanResult> {
    return await withActivityHeartbeat(
      Context.current(),
      ({ signal }) => cleanTurboCache(fetch, signal),
      { stage: "turbo-cache-clean" },
    );
  },
};
