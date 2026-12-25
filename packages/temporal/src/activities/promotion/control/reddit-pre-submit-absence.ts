import { createHash } from "node:crypto";
import { z } from "zod/v4";
import type { PromotionAbsenceEvidence } from "@shepherdjerred/ops-model/promotion/absence-resolution.ts";
import type {
  PromotionAttempt,
  PromotionTarget,
} from "#shared/promotion/model.ts";
import type { PromotionStore } from "#activities/promotion/store.ts";

type RedditEvidence = Extract<PromotionAbsenceEvidence, { action: "repost" }>;

const traceStep = z.object({
  endpoint: z.string(),
  action: z.string().nullable(),
  ref: z.string().nullable(),
  error: z.string().nullable(),
});
const runAudit = z.object({
  targetId: z.string(),
  completedAt: z.iso.datetime(),
  result: z.object({
    status: z.literal("blocked"),
    performedAction: z.literal(false),
    receipt: z.null(),
  }),
  browserTrace: z.array(traceStep).min(3).max(100),
});
const composerSnapshot = z.object({
  snapshot: z.object({
    nodes: z
      .array(
        z.object({
          ref: z.string(),
          role: z.string(),
          name: z.string().optional(),
          depth: z.number().int().optional(),
          tag: z.string().optional(),
        }),
      )
      .max(3000),
    untrustedContent: z.literal(true),
  }),
  scope: z.strictObject({}),
});

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const blockedByJournal =
  "Previous browser mutation is uncertain; inspect instead of writing again";

function parseJson(raw: string): unknown {
  return JSON.parse(raw);
}

const occlusion = z
  .string()
  .regex(/^action click: element is occluded: top=[\w-]+$/);

function nativeOcclusion(error: string | null) {
  // A click checks what is on top before it presses. This refusal differs from
  // a timeout or an unknown failure, which may have been sent. PinchTab wrote
  // the first form; those archived runs still need to be read.
  const archived = error?.match(
    /^Promotion browser \/tabs\/[0-9a-f]{32}\/action HTTP 500: (\{[^\n]*\})\n?$/i,
  )?.[1];
  if (archived !== undefined)
    return z
      .strictObject({
        code: z.literal("action_failed"),
        error: occlusion,
        retryable: z.literal(true),
      })
      .safeParse(parseJson(archived)).success;
  const current = error?.match(
    /^Promotion browser \/v1\/tabs\/tab_[0-9a-f-]{12}\/action HTTP 422: (\{[^\n]*\})\n?$/,
  )?.[1];
  return (
    current !== undefined &&
    z
      .strictObject({
        code: z.literal("element_occluded"),
        error: occlusion,
        retryable: z.literal(true),
        dispatched: z.literal(false),
      })
      .safeParse(parseJson(current)).success
  );
}

function postFailureRead(step: z.infer<typeof traceStep>) {
  // Mutating navigation also goes through the journal and cannot succeed
  // after the original error. The other allowed endpoints only inspect.
  return step.endpoint === "action"
    ? (step.action === "scroll" && step.error === null) ||
        (step.action === "click" && step.error === blockedByJournal)
    : step.action === null &&
        step.ref === null &&
        ((step.endpoint === "navigate" && step.error === null) ||
          ["snapshot", "control-state", "screenshot"].includes(step.endpoint));
}

function redditComposerUrl(target: PromotionTarget) {
  const targetUrl = new URL(target.url);
  const subreddit = /^\/r\/(\w+)\/$/.exec(targetUrl.pathname)?.[1];
  if (
    subreddit === undefined ||
    target.account !== "reddit" ||
    target.action !== "repost" ||
    targetUrl.origin !== "https://old.reddit.com" ||
    target.id !== `reddit-${subreddit.toLowerCase()}`
  )
    throw new Error("Reddit pre-submit evidence target mismatch");
  return `https://old.reddit.com/r/${subreddit}/submit?selftext=true`;
}

function requireComposerBaseline(
  attempt: PromotionAttempt,
  expectedUrl: string,
  expectedDigest: string,
) {
  const [baseline] = attempt.beforeSubmission;
  if (
    baseline === undefined ||
    attempt.beforeSubmission.length !== 1 ||
    baseline.url !== expectedUrl ||
    Date.parse(baseline.capturedAt) >= Date.parse(attempt.attemptedAt) ||
    attempt.contentExcerpt !== null ||
    attempt.contentHash !== digest("") ||
    attempt.receiptUrl !== null ||
    attempt.evidenceKey !== null ||
    attempt.settledAt !== null ||
    digest(baseline.text) !== expectedDigest
  )
    throw new Error(
      "Reddit pre-submit evidence requires the original empty composer snapshot",
    );
  return baseline;
}

async function readRunAudit(
  store: PromotionStore,
  attempt: PromotionAttempt,
  expectedDigest: string,
) {
  const archived = await store.read(
    `runs/${encodeURIComponent(attempt.occurrenceId)}.json`,
    z.unknown(),
  );
  if (
    archived === undefined ||
    digest(JSON.stringify(archived.value)) !== expectedDigest
  )
    throw new Error(
      "Reddit pre-submit archive is missing or differs from reviewed evidence",
    );
  return runAudit.parse(archived.value);
}

function unmodifiedTraceStep(
  step: z.infer<typeof traceStep> | undefined,
  endpoint: string,
) {
  return (
    step?.endpoint === endpoint &&
    step.action === null &&
    step.ref === null &&
    step.error === null
  );
}

function originalOccludedClick(audit: z.infer<typeof runAudit>) {
  const [navigate, snapshot, click, ...laterSteps] = audit.browserTrace;
  if (
    !unmodifiedTraceStep(navigate, "navigate") ||
    !unmodifiedTraceStep(snapshot, "snapshot") ||
    click?.endpoint !== "action" ||
    click.action !== "click" ||
    click.ref === null ||
    !nativeOcclusion(click.error) ||
    !laterSteps.every((step) => postFailureRead(step))
  )
    throw new Error(
      "Reddit pre-submit archive does not prove that the click stopped before dispatch",
    );
  return click.ref;
}

function assertFlairClick(baseline: string, ref: string) {
  const { nodes } = composerSnapshot.parse(parseJson(baseline)).snapshot;
  const index = nodes.findIndex((node) => node.ref === ref);
  const control = nodes[index];
  const selectedFlair = nodes[index - 1];
  const flairLabel = nodes[index - 2];
  if (
    control?.role !== "button" ||
    control.tag !== "button" ||
    control.name !== "select" ||
    control.depth === undefined ||
    selectedFlair?.role !== "StaticText" ||
    selectedFlair.name !== "(none)" ||
    flairLabel?.role !== "StaticText" ||
    flairLabel.name !== "Choose A Flair" ||
    flairLabel.depth !== control.depth - 1 ||
    nodes.filter((node) => node.ref === ref).length !== 1 ||
    !nodes.some(
      (node) =>
        node.ref !== control.ref &&
        node.role === "button" &&
        node.tag === "button" &&
        node.name === "SUBMIT",
    )
  )
    throw new Error(
      "Reddit pre-submit archive did not target the flair picker",
    );
}

export async function verifyRedditPreSubmitAbsence(input: {
  facts: RedditEvidence;
  target: PromotionTarget;
  attempt: PromotionAttempt;
  store: PromotionStore;
  originalClosedAt: string;
}) {
  const { target, attempt, facts, originalClosedAt } = input;
  const { basis, composerSnapshotSha256, runAuditSha256 } = facts.observation;
  const baseline = requireComposerBaseline(
    attempt,
    redditComposerUrl(target),
    composerSnapshotSha256,
  );
  const audit = await readRunAudit(input.store, attempt, runAuditSha256);
  const completedAt = Date.parse(audit.completedAt);
  if (
    audit.targetId !== target.id ||
    completedAt < Date.parse(attempt.attemptedAt) ||
    completedAt > Date.parse(originalClosedAt)
  )
    throw new Error(
      "Reddit pre-submit archive does not match the original run",
    );
  assertFlairClick(baseline.text, originalOccludedClick(audit));
  return {
    basis,
    runAuditSha256,
    composerSnapshotSha256,
  };
}
