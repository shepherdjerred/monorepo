import { parseArgs } from "node:util";
import {
  createAgentDispatchClient,
  DISPATCH_PROVIDER_CHOICES,
  DispatchProviderChoiceSchema,
  type AgentAssignmentRecord,
  type AgentDispatchClient,
  type CancelDispatchInput,
  type CancelDispatchResult,
  type DispatchProviderChoice,
  type DispatchStatusResponse,
  type EnqueueDispatchResult,
  type WorkerSummary,
} from "#lib/agent/dispatch/client.ts";
import { renderTable } from "#commands/agent-format.ts";
import { required } from "#commands/tracker/options.ts";

export type DispatchClientPort = Pick<
  AgentDispatchClient,
  "enqueue" | "status" | "cancel"
>;

export type DispatchClientFactory = (
  baseUrl: string | undefined,
) => Promise<DispatchClientPort>;

const ISSUE_IDENTIFIER_RE = /^[A-Z][A-Z0-9]{0,9}-\d+$/u;

function parseProviderChoice(raw: string | undefined): DispatchProviderChoice {
  if (raw === undefined) return "auto";
  const parsed = DispatchProviderChoiceSchema.safeParse(
    raw.trim().toLowerCase(),
  );
  if (!parsed.success) {
    throw new Error(
      `Invalid --provider "${raw}": expected one of ${DISPATCH_PROVIDER_CHOICES.join(", ")}`,
    );
  }
  return parsed.data;
}

function parseOptionalNonEmpty(
  raw: string | undefined,
  flag: string,
): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`${flag} must not be empty`);
  }
  return trimmed;
}

function parseLocks(rawLocks: readonly string[] | undefined): string[] {
  if (rawLocks === undefined || rawLocks.length === 0) return [];
  const locks: string[] = [];
  for (const raw of rawLocks) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length === 0) {
        throw new Error("--lock must not contain empty values");
      }
      locks.push(trimmed);
    }
  }
  return locks;
}

function formatPct(value: number | null): string {
  return value === null ? "-" : `${String(Math.round(value))}%`;
}

function formatMemory(worker: WorkerSummary): string {
  const used = formatPct(worker.memoryUsedPct);
  const pressure = worker.memoryPressure ?? "normal";
  return pressure === "normal" ? used : `${used} (${pressure})`;
}

function formatBranchOrPr(assignment: AgentAssignmentRecord): string {
  const pr =
    assignment.prNumber === null ? null : `PR#${String(assignment.prNumber)}`;
  if (pr !== null && assignment.branch !== null) {
    return `${assignment.branch} (${pr})`;
  }
  return pr ?? assignment.branch ?? "-";
}

function trimmedOrUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

function formatWorkersTable(workers: readonly WorkerSummary[]): string {
  if (workers.length === 0) return "No workers reported.";
  return renderTable([
    ["WORKER", "ONLINE", "CPU", "RAM", "AGENTS", "LOCKS"],
    ...workers.map((worker) => [
      worker.id,
      worker.online ? "online" : "offline",
      formatPct(worker.cpuUtilPct),
      formatMemory(worker),
      String(worker.activeAgents),
      worker.activeLocks.length > 0 ? worker.activeLocks.join(", ") : "-",
    ]),
  ]);
}

function formatAssignmentsTable(
  assignments: readonly AgentAssignmentRecord[],
): string {
  if (assignments.length === 0) return "No active or queued assignments.";
  return renderTable([
    ["ISSUE", "STATUS", "PROVIDER", "WORKER", "BRANCH / PR"],
    ...assignments.map((item) => [
      item.issueIdentifier,
      item.status,
      item.provider ?? item.requestedProvider,
      item.workerMachine ?? item.requestedWorker ?? "-",
      formatBranchOrPr(item),
    ]),
  ]);
}

export function formatDispatchEnqueued(result: EnqueueDispatchResult): string {
  const { assignment } = result;
  const provider = assignment.provider ?? assignment.requestedProvider;
  const worker =
    assignment.workerMachine ?? assignment.requestedWorker ?? "auto";
  const suffix = result.created ? "" : " (existing)";
  return `Queued ${assignment.issueIdentifier} (${assignment.id}) — provider: ${provider}, worker: ${worker}${suffix}`;
}

export function formatDispatchQueue(status: DispatchStatusResponse): string {
  return [
    "Workers:",
    formatWorkersTable(status.workers),
    "",
    "Queue:",
    formatAssignmentsTable(status.activeAssignments),
  ].join("\n");
}

function extractCancelledAssignment(
  result: CancelDispatchResult,
): AgentAssignmentRecord | null {
  return "assignment" in result ? result.assignment : result;
}

export function formatDispatchCancelled(
  result: CancelDispatchResult,
  target: string,
): string {
  const assignment = extractCancelledAssignment(result);
  if (assignment === null) {
    return `No active assignment cancelled for ${target}.`;
  }
  return `Cancelled ${assignment.issueIdentifier} (${assignment.id}) — status: ${assignment.status}`;
}

export function buildCancelInput(
  target: string,
  reason: string | undefined,
): CancelDispatchInput {
  const trimmed = target.trim();
  if (trimmed.length === 0) {
    throw new Error("Target issue identifier or assignment ID is required");
  }
  const base = ISSUE_IDENTIFIER_RE.test(trimmed)
    ? { issueIdentifier: trimmed }
    : { assignmentId: trimmed };
  return reason === undefined ? base : { ...base, reason };
}

export async function handleDispatchSubcommand(
  args: string[],
  openClient: DispatchClientFactory = (baseUrl) =>
    createAgentDispatchClient({ baseUrl }),
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      provider: { type: "string" },
      worker: { type: "string" },
      lock: { type: "string", multiple: true },
      note: { type: "string" },
      json: { type: "boolean", default: false },
      "agents-url": { type: "string" },
    },
  });
  const issueIdentifier = required(
    trimmedOrUndefined(positionals[0]),
    "Issue identifier (e.g. AI-123)",
  );
  const provider = parseProviderChoice(values.provider);
  const worker = parseOptionalNonEmpty(values.worker, "--worker");
  const resourceLocks = parseLocks(values.lock);
  const note = parseOptionalNonEmpty(values.note, "--note");

  const client = await openClient(values["agents-url"]);
  const result = await client.enqueue({
    issueIdentifier,
    provider,
    ...(worker === undefined ? {} : { worker }),
    ...(resourceLocks.length === 0 ? {} : { resourceLocks }),
    ...(note === undefined ? {} : { note }),
  });
  console.log(
    values.json ? JSON.stringify(result) : formatDispatchEnqueued(result),
  );
}

export async function handleQueueSubcommand(
  args: string[],
  openClient: DispatchClientFactory = (baseUrl) =>
    createAgentDispatchClient({ baseUrl }),
): Promise<void> {
  const { values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "agents-url": { type: "string" },
    },
  });
  const client = await openClient(values["agents-url"]);
  const status = await client.status();
  console.log(
    values.json ? JSON.stringify(status) : formatDispatchQueue(status),
  );
}

export async function handleCancelSubcommand(
  args: string[],
  openClient: DispatchClientFactory = (baseUrl) =>
    createAgentDispatchClient({ baseUrl }),
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      reason: { type: "string" },
      json: { type: "boolean", default: false },
      "agents-url": { type: "string" },
    },
  });
  const target = required(
    trimmedOrUndefined(positionals[0]),
    "Issue identifier or assignment ID",
  );
  const reason = parseOptionalNonEmpty(values.reason, "--reason");
  const client = await openClient(values["agents-url"]);
  const result = await client.cancel(buildCancelInput(target, reason));
  console.log(
    values.json
      ? JSON.stringify(result)
      : formatDispatchCancelled(result, target),
  );
}
