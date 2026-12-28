import type { MergeTrainList } from "@shepherdjerred/ops-model/merge-train.ts";
import { parseArgs } from "node:util";
import {
  MergeIdSchema,
  MergePriorityRequestSchema,
  type MergeList,
  type MergeMember,
  type MergePriorityReceipt,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  timingWithDelivery,
  type TimingReport,
} from "#lib/merge/deployment.ts";
import { parseTimeout } from "#lib/ci/arguments.ts";
import { waitForMerge, type MergeClient } from "#lib/merge/client.ts";
import { recordPrOwnershipLinks } from "#lib/agent/pr-link.ts";
import type { submitMembers } from "#lib/git-spice/merge-stack.ts";
import type { refreshMembers } from "#lib/git-spice/merge-refresh.ts";

export class MergeUsageError extends Error {}

function readOptions(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      "hub-url": { type: "string" },
      "request-id": { type: "string" },
      "expected-attempt": { type: "string" },
      reason: { type: "string" },
      refresh: { type: "boolean" },
      head: { type: "string" },
      stack: { type: "boolean" },
      atomic: { type: "boolean" },
      "needs-action": { type: "boolean" },
      incident: { type: "string" },
      after: { type: "string" },
      timeout: { type: "string" },
      service: { type: "string" },
      component: { type: "string" },
    },
  });
}
type Values = ReturnType<typeof readOptions>["values"];
function validateSubmission(
  values: Values,
  target: string | undefined,
  land: boolean,
) {
  const stack = values.stack === true;
  if (
    stack !== Boolean(values.atomic) ||
    (stack &&
      (land || values.head !== undefined || values.incident !== undefined))
  )
    throw new MergeUsageError(
      "Use --stack --atomic together for a registered stack, without --head or --incident",
    );
  if (
    (target === undefined && !land && !stack) ||
    (target !== undefined &&
      (!/^[1-9]\d*$/u.test(target) || !Number.isSafeInteger(Number(target))))
  )
    throw new MergeUsageError("Expected a positive pull request number");
  validatePin(values);
}
function validatePin(values: Values) {
  if (values.head !== undefined && !/^[a-f0-9]{40}$/iu.test(values.head))
    throw new MergeUsageError("--head must be a full SHA");
  if (
    values.incident !== undefined &&
    !/^INC-[1-9]\d{0,15}$/u.test(values.incident)
  )
    throw new MergeUsageError("Expected an incident ID such as INC-12");
}
function validateOperation(
  command: string,
  values: Values,
  target: string | undefined,
  land: boolean,
) {
  if (command === "submit") validateSubmission(values, target, land);
  else {
    if (
      values.stack === true ||
      values.atomic === true ||
      values.head !== undefined ||
      values.incident !== undefined
    )
      throw new MergeUsageError("Submission options require submit");
    if (
      command !== "list" &&
      command !== "trains" &&
      !MergeIdSchema.safeParse(target).success
    )
      throw new MergeUsageError("Expected a batch ID such as MB-123");
  }
  if (
    values["request-id"] !== undefined &&
    !["submit", "retry", "cancel", "prioritize"].includes(command)
  )
    throw new MergeUsageError("--request-id requires a mutation");
  if (command !== "list" && values["needs-action"] === true)
    throw new MergeUsageError("--needs-action requires list");
  validateWait(command, values, land);
}
function validateWait(command: string, values: Values, land: boolean) {
  if (!land && command !== "wait" && values.timeout !== undefined)
    throw new MergeUsageError("--timeout requires wait");
  if (
    values.after !== undefined &&
    (command !== "wait" || !/^(?:0|[1-9]\d{0,9})$/u.test(values.after))
  )
    throw new MergeUsageError(
      "--after requires a nonnegative attempt number with wait",
    );
}
function validateAttempt(command: string, values: Values) {
  if (
    values.service !== undefined &&
    (command !== "timing" ||
      !/^[a-z0-9][a-z0-9.-]{0,99}$/u.test(values.service))
  )
    throw new MergeUsageError("--service requires timing and a service ID");
  if (
    values.component !== undefined &&
    (values.service === undefined ||
      !/^[a-z0-9][\w.:/-]{0,159}$/iu.test(values.component))
  )
    throw new MergeUsageError(
      "--component requires --service and a Delivery component key",
    );
  const expected = values["expected-attempt"];
  if (
    expected !== undefined &&
    (!["retry", "cancel", "prioritize"].includes(command) ||
      !/^[1-9]\d{0,9}$/u.test(expected))
  )
    throw new MergeUsageError(
      "--expected-attempt requires retry, cancel or prioritize and a positive attempt number",
    );
  return expected;
}
function priorityReason(command: string, values: Values) {
  if (command !== "prioritize") {
    if (values.reason !== undefined)
      throw new MergeUsageError("--reason requires prioritize");
    return;
  }
  if (values["expected-attempt"] === undefined)
    throw new MergeUsageError("prioritize requires --expected-attempt N");
  const { reason } = MergePriorityRequestSchema.shape;
  const parsed = reason.safeParse(values.reason);
  if (!parsed.success)
    throw new MergeUsageError(
      "prioritize requires a single-line --reason of 1 to 240 characters",
    );
  return parsed.data;
}
function validateRefresh(command: string, values: Values) {
  if (
    values.refresh === true &&
    (command !== "retry" ||
      values["expected-attempt"] === undefined ||
      values["hub-url"] !== undefined)
  )
    throw new MergeUsageError(
      "--refresh requires retry --expected-attempt N against the configured Hub",
    );
}
export function parseMergeOptions(
  command: string | undefined,
  args: string[],
  land = false,
) {
  const { values, positionals } = readOptions(args);
  const target = positionals[0];
  if (
    command === undefined ||
    ![
      "submit",
      "status",
      "wait",
      "retry",
      "prioritize",
      "cancel",
      "list",
      "trains",
      "timing",
    ].includes(command)
  )
    throw new MergeUsageError("Unknown Merge command");
  if (
    positionals.length > 1 ||
    (target !== undefined && (command === "list" || command === "trains"))
  )
    throw new MergeUsageError("Unexpected positional arguments");
  validateOperation(command, values, target, land);
  const expected = validateAttempt(command, values);
  validateRefresh(command, values);
  return {
    command,
    refresh: values.refresh === true,
    target,
    service: values.service,
    component: values.component,
    land,
    stack: values.stack === true,
    head: values.head?.toLowerCase(),
    incident: values.incident,
    needsAction: values["needs-action"] ?? false,
    after: Number(values.after ?? 0),
    expectedAttempt: expected === undefined ? undefined : Number(expected),
    reason: priorityReason(command, values),
    timeout:
      values.timeout === undefined ? undefined : parseTimeout(values.timeout),
    hubUrl: values["hub-url"],
    requestId: values["request-id"] ?? crypto.randomUUID(),
    replay: values["request-id"] !== undefined,
  };
}

type Options = ReturnType<typeof parseMergeOptions>;
export type MergeResult =
  | MergeStatus
  | MergePriorityReceipt
  | MergeList
  | MergeTrainList
  | TimingReport;
type Runtime = {
  client: Pick<
    MergeClient,
    "submit" | "status" | "list" | "mutate" | "timing"
  > &
    Partial<Pick<MergeClient, "trains" | "prioritize">>;
  members: typeof submitMembers;
  refresh?: typeof refreshMembers;
  signal: AbortSignal;
  accepted?: (item: MergeStatus) => void;
  claimPrs?:
    | ((prs: readonly number[], source: string) => Promise<void>)
    | undefined;
};

async function claimBatchMembers(
  item: MergeStatus,
  source: string,
  runtime: Runtime,
): Promise<void> {
  const prs = item.members.map((member) => member.pr);
  if (prs.length === 0) return;
  if (runtime.claimPrs !== undefined) {
    await runtime.claimPrs(prs, source);
    return;
  }
  await recordPrOwnershipLinks({
    targets: prs.map((pr) => ({ ref: pr })),
    source,
    role: "owner",
    status: "claimed",
  });
}

async function retryMembers(
  item: MergeStatus,
  runtime: Runtime,
): Promise<MergeMember[]> {
  const top = item.members.at(-1);
  if (!top) throw new Error("Missing batch members");
  const next = await runtime.members(
    String(top.pr),
    item.mode !== "single",
    runtime.signal,
    true,
  );
  if (
    next.length !== item.members.length ||
    next.some((member, i) => member.pr !== item.members[i]?.pr)
  )
    throw new Error("The ordered PRs have changed. Submit a new batch.");
  return next;
}

async function submit(options: Options, runtime: Runtime) {
  const { client, signal } = runtime;
  const { target, stack, land, requestId } = options;
  const members = await runtime.members(target, stack, signal);
  if (options.head !== undefined && members[0]?.headSha !== options.head)
    throw new Error("PR head changed before submission");
  const item = await client.submit(
    {
      mode: stack ? "atomic" : "single",
      requestId,
      members,
      ...(options.incident === undefined
        ? {}
        : { incidentId: options.incident }),
    },
    signal,
  );
  await claimBatchMembers(item, "toolkit:merge-submit", runtime);
  if (!land || item.needsAction || item.terminal) return item;
  runtime.accepted?.(item);
  return waitForMerge(client, item.id, 0, signal);
}
export async function runMerge(
  options: Options,
  runtime: Runtime,
): Promise<MergeResult> {
  const { client, signal } = runtime;
  const { command, target } = options;
  if (command === "list") return client.list(options.needsAction, signal);
  if (command === "trains") {
    if (client.trains === undefined)
      throw new Error("Merge client does not support trains");
    return client.trains(signal);
  }
  if (command === "submit") return submit(options, runtime);
  const id = MergeIdSchema.parse(target);
  if (command === "timing") {
    const timing = await client.timing(id, signal);
    if (options.service === undefined) return timing;
    return timingWithDelivery(timing, await client.status(id, signal), {
      service: options.service,
      component: options.component,
    });
  }
  if (command === "wait") {
    let claimed = false;
    const observedClient: Pick<MergeClient, "status"> = {
      status: async (batchId, sig, after) => {
        const snapshot = await client.status(batchId, sig, after);
        if (!claimed) {
          claimed = true;
          await claimBatchMembers(snapshot, "toolkit:merge-wait", runtime);
        }
        return snapshot;
      },
    };
    return waitForMerge(observedClient, id, options.after, signal);
  }
  const item = await client.status(id, signal);
  if (command === "status") return item;
  return mutate(item, options, runtime);
}

async function mutate(item: MergeStatus, options: Options, runtime: Runtime) {
  const { command, requestId } = options;
  const { client, signal } = runtime;
  const { id } = item;
  if (
    (command === "prioritize" || options.refresh || !options.replay) &&
    options.expectedAttempt !== undefined &&
    options.expectedAttempt !== item.attempt
  )
    throw new MergeUsageError(
      `Expected attempt ${String(options.expectedAttempt)}, found ${String(item.attempt)}. Refresh status.`,
    );
  const input = {
    requestId,
    expectedAttempt: options.expectedAttempt ?? item.attempt,
  };
  if (command === "prioritize") {
    if (client.prioritize === undefined)
      throw new Error("Merge client does not support priority requests");
    if (options.reason === undefined || options.expectedAttempt === undefined)
      throw new MergeUsageError("Missing priority request inputs");
    return client.prioritize(
      id,
      { ...input, members: item.members, reason: options.reason },
      signal,
    );
  }
  if (command === "cancel") return client.mutate(id, command, input, signal);
  if (command !== "retry") throw new MergeUsageError("Unsupported action");
  const members = options.refresh
    ? await mechanicalRetry(item, runtime)
    : await retryMembers(item, runtime);
  return client.mutate(id, command, { ...input, members }, signal);
}

async function mechanicalRetry(item: MergeStatus, runtime: Runtime) {
  if (runtime.refresh === undefined)
    throw new Error("Missing git-spice refresh support");
  return runtime.refresh(item, runtime.signal, async () => {
    const current = await runtime.client.status(item.id, runtime.signal);
    if (
      current.revision !== item.revision ||
      current.attempt !== item.attempt ||
      current.state !== "needs-action"
    )
      throw new Error(
        "Batch changed during refresh. Check status before continuing.",
      );
  });
}
