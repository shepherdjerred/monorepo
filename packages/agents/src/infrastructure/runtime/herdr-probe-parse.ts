import { z } from "zod";
import type {
  RuntimeSessionSummary,
  RuntimeWorkerConfig,
  WorkerProbeResult,
} from "#domain/execution-runtime.ts";
import type {
  CommandRunOptions,
  CommandRunResult,
} from "#infrastructure/runtime/command-runner.ts";

const MachineEntrySchema = z.looseObject({
  name: z.string().min(1),
  state: z.string().optional(),
  why: z.string().nullable().optional(),
});

const MachineLsSchema = z.looseObject({
  machines: z.array(MachineEntrySchema),
});

const TerminalEntrySchema = z.looseObject({
  address: z.string().min(1),
  state: z.string().min(1),
  labels: z.record(z.string(), z.string()).nullish(),
});

const TerminalListReplySchema = z.looseObject({
  result: z.looseObject({
    terminals: z.array(TerminalEntrySchema),
  }),
});

export type HerdrMachineStatus = {
  readonly name: string;
  readonly state: string;
  readonly why: string | null;
};

type RegistrationStatus = {
  readonly reachable: boolean;
  readonly error: string | null;
};

type SessionListOutcome =
  | {
      readonly ok: true;
      readonly byWorker: ReadonlyMap<string, readonly RuntimeSessionSummary[]>;
    }
  | { readonly ok: false; readonly error: string };

export const TERMINAL_LIST_JSONRPC_REQUEST = `${JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "terminal.list",
  params: {},
})}\n`;

export function firstNonEmptyLine(text: string): string | null {
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

export function lastNonEmptyLine(text: string): string | null {
  const lines = text.split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const trimmed = lines[index]?.trim() ?? "";
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

export function commandError(
  result: CommandRunResult,
  fallback: string,
): string {
  return (
    firstNonEmptyLine(result.stderr) ??
    firstNonEmptyLine(result.stdout) ??
    `${fallback} exited ${String(result.exitCode)}`
  );
}

export function unreachableProbe(
  workerId: string,
  checkedAt: string,
  error: string | null,
): WorkerProbeResult {
  return { workerId, reachable: false, checkedAt, liveSessions: [], error };
}

export function qualifySessionRef(
  workerId: string,
  sessionRef: string,
): string {
  const trimmed = sessionRef.trim();
  return trimmed.includes("/") ? trimmed : `${workerId}/${trimmed}`;
}

export function posixSingleQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

export function buildMachineViaCommand(
  sshConfigPath: string,
  workerId: string,
): string {
  return `ssh -F ${posixSingleQuote(sshConfigPath)} ${posixSingleQuote(workerId)}`;
}

export function parseMachineListJson(
  stdout: string,
): ReadonlyMap<string, HerdrMachineStatus> | null {
  try {
    const parsed = MachineLsSchema.parse(JSON.parse(stdout));
    const map = new Map<string, HerdrMachineStatus>();
    for (const machine of parsed.machines) {
      map.set(machine.name, {
        name: machine.name,
        state: machine.state ?? "unknown",
        why: machine.why ?? null,
      });
    }
    return map;
  } catch {
    return null;
  }
}

function toSessionSummary(
  entry: z.infer<typeof TerminalEntrySchema>,
): RuntimeSessionSummary {
  const rawInitiator = entry.labels?.["agent.initiator"]?.trim().toLowerCase();
  const rawIssue = entry.labels?.["agent.issue"]?.trim() ?? "";
  return {
    sessionRef: entry.address,
    initiator: rawInitiator === "machine" ? "machine" : "human",
    issueIdentifier: rawIssue.length > 0 ? rawIssue : null,
    state: entry.state,
  };
}

export function parseTerminalListReply(
  stdout: string,
): ReadonlyMap<string, readonly RuntimeSessionSummary[]> | null {
  const line = lastNonEmptyLine(stdout);
  if (line === null) return null;
  try {
    const parsed = TerminalListReplySchema.parse(JSON.parse(line));
    const byWorker = new Map<string, RuntimeSessionSummary[]>();
    for (const entry of parsed.result.terminals) {
      if (entry.state !== "live") continue;
      const slash = entry.address.indexOf("/");
      if (slash <= 0) continue;
      const workerId = entry.address.slice(0, slash);
      const list = byWorker.get(workerId) ?? [];
      list.push(toSessionSummary(entry));
      byWorker.set(workerId, list);
    }
    return byWorker;
  } catch {
    return null;
  }
}

type ProbeContext = {
  readonly hcBinary: string;
  readonly sshConfigPath: string | undefined;
  readonly probeTimeoutMs: number;
  readonly runSafe: (
    argv: readonly string[],
    options?: CommandRunOptions,
  ) => Promise<CommandRunResult>;
};

async function registerWorker(
  ctx: ProbeContext,
  worker: RuntimeWorkerConfig,
): Promise<string | null> {
  const targetArgs =
    ctx.sshConfigPath === undefined
      ? [worker.id]
      : ["--via", buildMachineViaCommand(ctx.sshConfigPath, worker.id)];
  const argv = [
    ctx.hcBinary,
    "machine",
    "add",
    ...targetArgs,
    "--name",
    worker.id,
    "--json",
  ];
  const result = await ctx.runSafe(argv, { timeoutMs: ctx.probeTimeoutMs });
  if (result.exitCode === 0) return null;
  const detail = commandError(result, "hc machine add");
  return detail.toLowerCase().includes("already") ? null : detail;
}

async function evaluateWorker(
  ctx: ProbeContext,
  worker: RuntimeWorkerConfig,
  knownMachines: ReadonlyMap<string, HerdrMachineStatus>,
): Promise<RegistrationStatus> {
  const known = knownMachines.get(worker.id);
  if (known !== undefined) {
    return known.state === "connected"
      ? { reachable: true, error: null }
      : {
          reachable: false,
          error: known.why ?? `worker state is ${known.state}`,
        };
  }
  const addError = await registerWorker(ctx, worker);
  return addError === null
    ? { reachable: true, error: null }
    : { reachable: false, error: addError };
}

async function listLiveSessions(
  ctx: ProbeContext,
): Promise<SessionListOutcome> {
  const result = await ctx.runSafe([ctx.hcBinary, "connect"], {
    stdin: TERMINAL_LIST_JSONRPC_REQUEST,
    timeoutMs: ctx.probeTimeoutMs,
  });
  if (result.exitCode !== 0) {
    return { ok: false, error: commandError(result, "hc connect") };
  }
  const byWorker = parseTerminalListReply(result.stdout);
  return byWorker === null
    ? { ok: false, error: "hc connect returned invalid terminal.list JSON" }
    : { ok: true, byWorker };
}

function toProbeResult(
  workerId: string,
  checkedAt: string,
  status: RegistrationStatus,
  sessions: SessionListOutcome | null,
): WorkerProbeResult {
  if (!status.reachable) {
    return unreachableProbe(workerId, checkedAt, status.error);
  }
  if (sessions === null || !sessions.ok) {
    const error =
      sessions === null ? "terminal list unavailable" : sessions.error;
    return unreachableProbe(workerId, checkedAt, error);
  }
  return {
    workerId,
    reachable: true,
    checkedAt,
    liveSessions: [...(sessions.byWorker.get(workerId) ?? [])],
    error: null,
  };
}

export async function probeHerdrWorkers(
  ctx: ProbeContext,
  workers: readonly RuntimeWorkerConfig[],
  checkedAt: string,
): Promise<readonly WorkerProbeResult[]> {
  if (workers.length === 0) return [];
  const lsResult = await ctx.runSafe(
    [ctx.hcBinary, "machine", "ls", "--json"],
    { timeoutMs: ctx.probeTimeoutMs },
  );
  const known =
    lsResult.exitCode === 0 ? parseMachineListJson(lsResult.stdout) : null;
  if (known === null) {
    const error = commandError(lsResult, "hc machine ls");
    return workers.map((w) => unreachableProbe(w.id, checkedAt, error));
  }
  const statuses = await Promise.all(
    workers.map((worker) => evaluateWorker(ctx, worker, known)),
  );
  const sessions = statuses.some((s) => s.reachable)
    ? await listLiveSessions(ctx)
    : null;
  return workers.map((worker, index) =>
    toProbeResult(
      worker.id,
      checkedAt,
      statuses[index] ?? { reachable: false, error: "missing probe status" },
      sessions,
    ),
  );
}
