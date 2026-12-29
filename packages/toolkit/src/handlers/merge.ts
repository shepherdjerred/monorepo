import { z } from "zod";
import {
  MergeStatusSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  MergeTrainStatusSchema,
  type MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import {
  parseMergeOptions,
  runMerge,
  type MergeResult,
} from "#commands/merge.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";
import { MergeClient } from "#lib/merge/client.ts";
import { submissionReader } from "#lib/git-spice/merge-stack.ts";
import { budgetProbe, BudgetDriftError } from "#lib/git-spice/budget-drift.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";

const HELP = `toolkit merge <COMMAND> [--json] [--hub-url URL]

  submit PR [--head SHA] [--incident INC-N]  Authorize an exact PR for landing
  submit --stack --atomic [TOP_PR]            Authorize a registered git-spice stack (2–15 PRs)
  status MB-N                                 Read current attempt and evidence
  timing MB-N [--service ID [--component KEY]] Read timings and optional production deployment
  wait MB-N [--after N] [--timeout 30m]       Wait for action after attempt N or a terminal result
  retry MB-N [--expected-attempt N]           Pin repaired heads in the same PR order
  retry MB-N --refresh --expected-attempt N   Restack and push only this clean local downstack
  prioritize MB-N --expected-attempt N --reason TEXT
                                              Request up to 3 hours of priority once per eligible attempt
  cancel MB-N [--expected-attempt N]          Ask Hub to cancel before dispatch
  list [--needs-action]                       Inspect batches
  trains                                      Inspect active and recent Merge Trains

Use --request-id UUID on writes for idempotency. Red main requires an authorized recovery PR.
Wait exits 0 merged, 1 needs action or cancelled, 2 usage/service error, 6 timed out.
Waiting has no side effects. Interrupting the client leaves the batch running.`;

function formatItem(item: MergeStatus): string {
  const members = item.members
    .map((m) => `#${String(m.pr)}@${m.headSha.slice(0, 10)}`)
    .join(" ");
  return [
    `${item.id} attempt ${String(item.attempt)} ${item.state} ${members}`,
    item.trainId === undefined ? null : `Train ${item.trainId}`,
    item.queuePosition === null
      ? null
      : `Queue position ${String(item.queuePosition)}`,
    item.reason,
    item.pipelineUrl,
    item.mainPipeline === undefined
      ? null
      : `Main ${item.mainPipeline.status}, ${String(item.mainPipeline.duplicateCount)} duplicates. ${item.mainPipeline.reason}\n${item.mainPipeline.urls.join("\n")}`,
    item.commits.length > 0 ? item.commits.join(" ") : null,
  ]
    .filter(Boolean)
    .join("\n");
}

function milliseconds(value: number | null) {
  return value === null ? "unavailable" : String(value) + "ms";
}
function safeJson(value: unknown) {
  return JSON.stringify(value, (_key, field: unknown) =>
    typeof field === "string" ? sanitizeText(field) : field,
  );
}
function formatTrain(train: MergeTrainStatus): string {
  const members = train.members
    .map(
      (entry) =>
        `${entry.batchId}(${entry.members.map((m) => `#${String(m.pr)}`).join(",")}:${entry.status})`,
    )
    .join(" ");
  return [
    `${train.id} attempt ${String(train.attempt)} ${train.state} base ${train.baseSha.slice(0, 10)} ${members}`,
    train.incidentId === undefined ? null : `Incident ${train.incidentId}`,
    train.parentTrainId === null
      ? null
      : `Bisected from ${train.parentTrainId}`,
    train.reason,
    train.pipelineUrl,
  ]
    .filter(Boolean)
    .join("\n");
}

function formatList(
  result: Extract<MergeResult, { items: (MergeStatus | MergeTrainStatus)[] }>,
) {
  if (result.items.length === 0) return "No batches";
  const first = result.items[0];
  if (MergeTrainStatusSchema.safeParse(first).success) {
    const trains = result.items.flatMap((entry) => {
      const parsed = MergeTrainStatusSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
    return (
      (trains.map((item) => formatTrain(item)).join("\n") ||
        "No merge trains") +
      (result.truncated === true ? "\nList truncated." : "")
    );
  }
  const batches = result.items.flatMap((entry) => {
    const parsed = MergeStatusSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  return (
    (batches.map((item) => formatItem(item)).join("\n") || "No batches") +
    (result.truncated === true
      ? "\nList truncated. Use status MB-N for older batches."
      : "")
  );
}
function formatTiming(report: Extract<MergeResult, { attempts: unknown }>) {
  const scope = [report.service, report.component].filter(Boolean).join("/");
  return report.attempts
    .map((a) =>
      [
        `${report.id} attempt ${String(a.attempt)} ${a.state}`,
        `queue ${String(a.queueMs)}ms`,
        `verification ${String(a.verificationMs)}ms`,
        `CI ${milliseconds(a.ciMs)}`,
        `landing ${milliseconds(a.landingMs)}`,
        `main proof ${milliseconds(a.mainProofMs)}`,
        `deploy ${scope} ${milliseconds(a.deployMs)}`,
        a.deployment === undefined
          ? null
          : `(${a.deployment.environmentId} ${a.deployment.deploymentId})`,
      ]
        .filter(Boolean)
        .join(" "),
    )
    .join("\n");
}
function formatReceipt(result: Exclude<MergeResult, MergeStatus>) {
  if ("items" in result) return formatList(result);
  if ("attempts" in result) return formatTiming(result);
  return `${result.id} attempt ${String(result.attempt)} priority requested at ${result.requestedAt}, expires at ${result.expiresAt}\nRequest ${result.requestId}`;
}
export function reportMerge(
  result: MergeResult,
  json: boolean,
  land: boolean,
  waiting: boolean,
): { text: string; exit: number } {
  if (!("state" in result))
    return {
      text: json ? safeJson(result) : formatReceipt(result),
      exit: 0,
    };
  const merged = result.state === "merged" || result.state === "landed";
  const body = land
    ? {
        ...result,
        outcome: merged ? "merged" : "failure",
        ready: merged,
        mergeCommitSha: merged ? result.commits.at(-1) : null,
      }
    : result;
  return {
    text: json ? safeJson(body) : formatItem(result),
    exit: waiting && !merged ? 1 : 0,
  };
}

async function defaultHub() {
  const config = await loadToolkitConfig();
  return config.value("opsDashboardUrl");
}

function showHelp(command: string | undefined, args: string[]) {
  return (
    command === undefined ||
    command === "--help" ||
    command === "-h" ||
    args.includes("--help") ||
    args.includes("-h")
  );
}

function failure(error: unknown, timedOut: boolean) {
  if (timedOut) return "Wait timed out. The batch was not cancelled.";
  if (error instanceof z.ZodError)
    return "Invalid Merge request or upstream response";
  return error instanceof Error ? sanitizeText(error.message) : "Merge failed";
}

function isExecution(
  command: string | undefined,
  args: string[],
  land: boolean,
) {
  return (
    !land && command === "execute" && args.length === 1 && args[0] === "--json"
  );
}

function isTrainExecution(
  command: string | undefined,
  args: string[],
  land: boolean,
) {
  return (
    !land &&
    command === "execute-train" &&
    args.length === 1 &&
    args[0] === "--json"
  );
}
function printLine(line: string) {
  console.log(line);
}

function failureReceipt(
  error: unknown,
  timedOut: boolean,
  request: {
    json: boolean;
    refresh: boolean;
    batch: string | undefined;
    requestId: string | undefined;
  },
) {
  const { json, batch, requestId } = request;
  const message = failure(error, timedOut);
  const resume =
    error instanceof BudgetDriftError ? undefined : recoveryHint(request);
  if (json)
    console.log(
      JSON.stringify({
        outcome: timedOut ? "timeout" : "error",
        ready: false,
        id: batch,
        requestId,
        resume,
        error: message,
      }),
    );
  else console.error([message, resume].filter(Boolean).join("\n"));
  process.exitCode = timedOut ? 6 : 2;
}

function recoveryHint(request: {
  refresh: boolean;
  batch: string | undefined;
  requestId: string | undefined;
}) {
  const { refresh, batch, requestId } = request;
  if (refresh && batch !== undefined) {
    return `Inspect toolkit merge status ${batch} and toolkit git-spice log short --no-prompt. Resolve any conflicts manually. If already pushed, retry without --refresh using the same attempt${requestId === undefined ? "" : ` and --request-id ${requestId}`}.`;
  }
  return requestId === undefined
    ? undefined
    : `Repeat with --request-id ${requestId} and unchanged inputs to recover the receipt.`;
}
function mutationRequestId(options: ReturnType<typeof parseMergeOptions>) {
  return ["retry", "cancel", "submit", "prioritize"].includes(options.command)
    ? z.uuid().parse(options.requestId)
    : undefined;
}

export async function handleMergeCommand(
  command: string | undefined,
  args: string[],
  land = false,
) {
  if (showHelp(command, args)) {
    console.log(HELP);
    return;
  }
  const json = args.includes("--json");
  const refresh = args.includes("--refresh");
  let deadline: AbortSignal | undefined;
  let batch: string | undefined;
  let requestId: string | undefined;
  try {
    if (isExecution(command, args, land)) {
      const { executeMergeWorker } = await import("#lib/merge/adapter.ts");
      console.log(JSON.stringify(await executeMergeWorker()));
      return;
    }
    if (isTrainExecution(command, args, land)) {
      const { executeMergeTrainWorker } =
        await import("#lib/merge/train-worker.ts");
      const lines = console[Symbol.asyncIterator]();
      try {
        printLine(
          JSON.stringify(await executeMergeTrainWorker(lines, printLine)),
        );
      } finally {
        // An open stdin reader would keep this finished process alive.
        await lines.return?.();
      }
      return;
    }
    const options = parseMergeOptions(command, args, land);
    requestId = mutationRequestId(options);
    if (options.command === "prioritize") batch = options.target;
    const base = options.hubUrl ?? (await defaultHub());
    deadline =
      options.timeout === undefined
        ? undefined
        : AbortSignal.timeout(options.timeout);
    const signal = deadline ?? new AbortController().signal;
    const result = await runMerge(options, {
      client: new MergeClient(base),
      members: submissionReader(budgetProbe(options, signal)),
      refresh: async (...params) => {
        const { refreshMembers } =
          await import("#lib/git-spice/merge-refresh.ts");
        return refreshMembers(...params);
      },
      signal,
      accepted: (item) => {
        batch = item.id;
        console.error(
          `Submitted ${item.id}. To resume, run toolkit merge wait ${item.id}.`,
        );
      },
    });
    const report = reportMerge(result, json, land, land || command === "wait");
    console.log(json ? report.text : sanitizeText(report.text));
    process.exitCode = report.exit;
  } catch (error) {
    failureReceipt(error, deadline?.aborted === true, {
      json,
      batch: refresh ? args.find((a) => /^MB-[1-9]\d*$/u.test(a)) : batch,
      refresh,
      requestId,
    });
  }
}
