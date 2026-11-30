import { createHash } from "node:crypto";
import { z } from "zod/v4";
import {
  BUILTBYBIT_THREAD_TITLE,
  BuiltByBitThreadUrlSchema,
  type BuiltByBitReceiptEvidence,
} from "@shepherdjerred/ops-model/promotion/bump-receipt-evidence.ts";
import type { PromotionStore } from "#activities/promotion/store.ts";
import type {
  PromotionAttempt,
  PromotionTarget,
} from "#shared/promotion/model.ts";
import { promotionDiagnosticKey } from "#activities/promotion/publication/diagnostic.ts";
import { assertPromotionTaskReceipt } from "#activities/promotion/publication/task-receipt.ts";
import type { BuzzActivityWindow } from "./buzz-activity-window.ts";

const successQuote = "Thread Bumped";
const Snapshot = z.object({
  scope: z.strictObject({}),
  snapshot: z.object({
    untrustedContent: z.literal(true),
    nodes: z
      .array(
        z.object({
          ref: z.string(),
          role: z.string(),
          name: z.string().optional(),
          tag: z.string().nullable().optional(),
          depth: z.number().int().optional(),
        }),
      )
      .max(3000),
  }),
});
const Observation = z.object({
  id: z.uuid(),
  url: BuiltByBitThreadUrlSchema,
  capturedAt: z.iso.datetime(),
  text: z.string(),
});
const Diagnostic = z.object({
  error: z.literal("Receipt requires exact browser readback"),
  draft: z.object({
    status: z.literal("verified"),
    performedAction: z.literal(true),
    receipt: z.object({
      status: z.literal("verified"),
      observationId: z.literal("o2"),
      ref: z.string(),
    }),
  }),
  observations: z.tuple([Observation, Observation]),
  browserTrace: z
    .array(
      z.object({
        endpoint: z.enum([
          "navigate",
          "snapshot",
          "control-state",
          "attr",
          "screenshot",
          "action",
        ]),
        action: z.string().nullable(),
        ref: z.string().nullable(),
        error: z.null(),
      }),
    )
    .min(4)
    .max(64),
});

function archivedClick(trace: z.infer<typeof Diagnostic>["browserTrace"]) {
  const [navigate, snapshot] = trace;
  const [click, ...otherActions] = trace.filter(
    (step) => step.endpoint === "action",
  );
  const later = trace.slice(2);
  if (
    navigate?.endpoint !== "navigate" ||
    snapshot?.endpoint !== "snapshot" ||
    click?.action !== "click" ||
    click.ref === null ||
    otherActions.length > 0 ||
    later.at(-1)?.endpoint !== "snapshot" ||
    later
      .slice(0, -1)
      .some(
        (step) => step.endpoint === "navigate" || step.endpoint === "snapshot",
      )
  )
    throw new Error(
      "BuiltByBit diagnostic does not contain one native bump click and readback",
    );
  return click.ref;
}

function bumpSnapshot(observation: z.infer<typeof Observation>) {
  const snapshot = Snapshot.parse(JSON.parse(observation.text));
  if (
    !snapshot.snapshot.nodes.some(
      (node) =>
        node.role === "heading" &&
        node.tag === "h1" &&
        node.name === BUILTBYBIT_THREAD_TITLE,
    )
  )
    throw new Error(
      "BuiltByBit diagnostic does not identify the existing showcase thread",
    );
  return snapshot.snapshot.nodes;
}

function verifyClickAndToast(archive: z.infer<typeof Diagnostic>) {
  const [before, after] = archive.observations;
  const clickRef = archivedClick(archive.browserTrace);
  const beforeNodes = bumpSnapshot(before);
  const afterNodes = bumpSnapshot(after);
  const controls = beforeNodes.filter(
    (node) =>
      node.ref === clickRef || (node.role === "link" && node.name === "Bump"),
  );
  const [control] = controls;
  const receipts = afterNodes.filter(
    (node) =>
      node.ref === archive.draft.receipt.ref || node.name === successQuote,
  );
  const [receipt] = receipts;
  if (
    control?.ref !== clickRef ||
    control.role !== "link" ||
    control.tag !== "a" ||
    control.name !== "Bump" ||
    controls.length !== 1 ||
    beforeNodes.some((node) => node.name === successQuote) ||
    receipt?.ref !== archive.draft.receipt.ref ||
    receipt.role !== "StaticText" ||
    receipt.depth !== 5 ||
    receipt.name !== successQuote ||
    receipts.length !== 1
  )
    throw new Error(
      "BuiltByBit diagnostic does not prove native Thread Bumped confirmation",
    );
}

function verifyObservationTimes(input: {
  before: z.infer<typeof Observation>;
  after: z.infer<typeof Observation>;
  evidence: BuiltByBitReceiptEvidence;
  attempt: PromotionAttempt;
  activityWindow: BuzzActivityWindow;
}) {
  const { before, after, evidence, attempt, activityWindow } = input;
  const startedAt = Date.parse(activityWindow.startedAt);
  const completedAt = Date.parse(activityWindow.completedAt);
  const attemptedAt = Date.parse(attempt.attemptedAt);
  const beforeAt = Date.parse(before.capturedAt);
  const afterAt = Date.parse(after.capturedAt);
  if (
    evidence.observation.lastActionAt !== after.capturedAt ||
    !(
      startedAt <= beforeAt &&
      beforeAt < attemptedAt &&
      attemptedAt < afterAt &&
      afterAt < completedAt
    )
  )
    throw new Error(
      "BuiltByBit confirmation is outside the original native Activity window",
    );
}

export async function verifyBuiltByBitReceiptEvidence(input: {
  evidence: BuiltByBitReceiptEvidence;
  target: PromotionTarget;
  attempt: PromotionAttempt;
  activityWindow: BuzzActivityWindow;
  store: PromotionStore;
}) {
  const { evidence, attempt } = input;
  const archived = await input.store.read(
    promotionDiagnosticKey(attempt.occurrenceId),
    z.unknown(),
  );
  // The object-store writer serializes immutable diagnostics using the same JSON format.
  const digest =
    archived === undefined
      ? undefined
      : createHash("sha256")
          .update(JSON.stringify(archived.value, null, 2))
          .digest("hex");
  if (
    archived === undefined ||
    digest !== evidence.observation.diagnosticSha256
  )
    throw new Error(
      "BuiltByBit diagnostic is missing or differs from reviewed evidence",
    );

  const archive = Diagnostic.parse(archived.value);
  const [before, after] = archive.observations;
  const [baseline] = attempt.beforeSubmission;
  if (
    before.url !== evidence.entity.url ||
    after.url !== before.url ||
    baseline?.id !== before.id ||
    baseline.url !== before.url ||
    baseline.capturedAt !== before.capturedAt ||
    baseline.text !== before.text ||
    attempt.beforeSubmission.length !== 1 ||
    attempt.contentExcerpt !== null ||
    attempt.contentHash !== createHash("sha256").update("").digest("hex") ||
    attempt.receiptUrl !== null ||
    attempt.evidenceKey !== null ||
    attempt.settledAt !== null
  )
    throw new Error(
      "BuiltByBit diagnostic does not match the original effect checkpoint",
    );
  verifyObservationTimes({ ...input, before, after });
  verifyClickAndToast(archive);
  assertPromotionTaskReceipt({
    target: input.target,
    pending: attempt,
    page: after,
    receipt: {
      status: "verified",
      quote: successQuote,
      url: after.url,
      occurrenceId: attempt.occurrenceId,
    },
  });
  return { basis: evidence.observation.basis, diagnosticSha256: digest };
}
