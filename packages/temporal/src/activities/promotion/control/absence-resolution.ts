import { createHash } from "node:crypto";
import { z } from "zod/v4";
import {
  PromotionAbsenceEvidenceSchema,
  PromotionAbsenceResolutionSchema,
  type PromotionAbsenceResolution,
  type PromotionAbsenceEvidence,
} from "@shepherdjerred/ops-model/promotion/absence-resolution.ts";
import { BUZZ_LISTING_URL } from "@shepherdjerred/ops-model/promotion/buzz-receipt-evidence.ts";
import {
  BUILTBYBIT_TARGET_ID,
  BUILTBYBIT_TARGET_URL,
  PromotionBumpReceiptEvidenceSchema,
  type PromotionBumpReceiptEvidence,
} from "@shepherdjerred/ops-model/promotion/bump-receipt-evidence.ts";
import {
  assertPromotionUrl,
  PromotionStateSchema,
  type PromotionState,
  type PromotionTarget,
  type PromotionAttempt,
} from "#shared/promotion/model.ts";
import type { PromotionStore } from "#activities/promotion/store.ts";
import type { BuzzActivityWindow } from "./buzz-activity-window.ts";
import { validateBuzzReceiptEvidence } from "./buzz-receipt-evidence.ts";
import { verifyBuiltByBitReceiptEvidence } from "./builtbybit-receipt-evidence.ts";
import { verifyRedditPreSubmitAbsence } from "./reddit-pre-submit-absence.ts";

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const ClosedOwner = z.strictObject({
  occurrenceId: z.string(),
  closedAt: z.iso.datetime(),
});
const Audit = z.strictObject({
  version: z.literal(1),
  decision: z.enum(["operator-attested-no-action", "operator-attested-bump"]),
  resolutionId: z.uuid(),
  targetId: z.string(),
  expectedStateEtag: z.string(),
  evidenceSha256: z.string(),
  evidenceJson: z.string(),
  preparedAt: z.iso.datetime(),
  closedOwners: z.array(ClosedOwner),
});
type OwnerRead = (
  workflowId: string,
  runId?: string,
) => Promise<{
  workflowId: string;
  runId: string;
  type: string;
  status: string;
  closedAt: string | null;
}>;
type ResolutionEvidence =
  | PromotionAbsenceEvidence
  | PromotionBumpReceiptEvidence;
type ResolutionInput = {
  request: unknown;
  namespace: string;
  target: PromotionTarget;
  store: PromotionStore;
  readOwner: OwnerRead;
  readBuzzActivityWindow?: (
    workflowId: string,
    runId: string,
  ) => Promise<BuzzActivityWindow>;
  now: () => number;
};

function resolutionOutcome(facts: ResolutionEvidence) {
  if ("decision" in facts) {
    return {
      decision: "verified",
      auditDecision: "operator-attested-bump",
      directory: "receipt-resolutions",
      receiptUrl: facts.entity.url,
      settledAt: facts.observation.lastActionAt,
      blockedReason:
        "Bump receipt verified by operator. Target paused pending explicit resume.",
    } as const;
  }
  return {
    decision: "no-action",
    auditDecision: "operator-attested-no-action",
    directory: "absence-resolutions",
    receiptUrl: null,
    settledAt: null,
    blockedReason:
      "Absence resolved by operator; paused pending explicit resume",
  } as const;
}

function evidence(
  input: PromotionAbsenceResolution,
  target: PromotionTarget,
  expectedNamespace: string,
) {
  if (sha256(input.evidenceJson) !== input.evidenceSha256)
    throw new Error("Absence evidence digest mismatch");
  let json: unknown;
  try {
    json = JSON.parse(input.evidenceJson);
  } catch {
    throw new Error("Invalid absence evidence JSON");
  }
  const parsed = (
    input.operation === "resolve-bump-receipt"
      ? PromotionBumpReceiptEvidenceSchema
      : PromotionAbsenceEvidenceSchema
  ).safeParse(json);
  if (!parsed.success) throw new Error("Invalid promotion resolution evidence");
  const value = parsed.data;
  if (
    value.namespace !== expectedNamespace ||
    value.targetId !== input.targetId ||
    target.id !== input.targetId
  )
    throw new Error("Absence evidence target or namespace mismatch");
  if ("decision" in value) {
    const expectedUrl =
      value.targetId === BUILTBYBIT_TARGET_ID
        ? BUILTBYBIT_TARGET_URL
        : BUZZ_LISTING_URL;
    if (
      target.action !== "bump" ||
      target.url !== expectedUrl ||
      (value.targetId === BUILTBYBIT_TARGET_ID &&
        (target.account !== "builtbybit" || target.discord !== undefined))
    )
      throw new Error("Bump receipt target manifest mismatch");
  } else if (value.action === "bump") {
    validateBumpEvidence(value, target);
  }
  return value;
}

function validateBumpEvidence(
  value: Extract<PromotionAbsenceEvidence, { action: "bump" }>,
  target: PromotionTarget,
) {
  if (
    target.action !== "bump" ||
    target.discord !== undefined ||
    value.entity.url !== target.url ||
    value.entity.slug !==
      new URL(target.url).pathname.split("/").findLast(Boolean)
  )
    throw new Error("Absence evidence target or entity URL mismatch");
  assertPromotionUrl(target, value.observation.pageUrl);
  for (const artifact of value.observation.artifacts)
    if (artifact.kind === "official-source")
      assertPromotionUrl(target, artifact.url);
  if (
    Date.parse(value.observation.lastActionAt) >=
      Date.parse(value.attemptedAt) ||
    Date.parse(value.observation.observedAt) <= Date.parse(value.attemptedAt)
  )
    throw new Error("Absence watermark does not predate the original attempt");
}

async function closedOwners(
  input: PromotionAbsenceResolution,
  state: PromotionState,
  original: string,
  readOwner: OwnerRead,
) {
  const workflowId = `storm-promotion/${input.targetId}`;
  const prefix = `${workflowId}/`;
  const latest = await readOwner(workflowId);
  const occurrences = new Set([original, `${prefix}${latest.runId}`]);
  if (state.lock !== null) occurrences.add(state.lock.occurrenceId);
  const result = [];
  for (const occurrenceId of occurrences) {
    if (
      !occurrenceId.startsWith(prefix) ||
      !z.uuid().safeParse(occurrenceId.slice(prefix.length)).success
    )
      throw new Error("Absence resolution owner identity mismatch");
    const runId = occurrenceId.slice(prefix.length);
    const owner =
      occurrenceId === `${prefix}${latest.runId}`
        ? latest
        : await readOwner(workflowId, runId);
    if (
      owner.workflowId !== workflowId ||
      owner.runId !== runId ||
      owner.type !== "runStormPromotion" ||
      ![
        "COMPLETED",
        "FAILED",
        "TIMED_OUT",
        "CANCELLED",
        "TERMINATED",
        "CONTINUED_AS_NEW",
      ].includes(owner.status) ||
      owner.closedAt === null ||
      !z.iso.datetime().safeParse(owner.closedAt).success
    )
      throw new Error(
        "Absence resolution requires closed original and latest owners",
      );
    result.push({ occurrenceId, closedAt: owner.closedAt });
  }
  return result;
}

function originalAttempt(state: PromotionState, facts: ResolutionEvidence) {
  const matching = state.attempts.filter(
    (a) => a.occurrenceId === facts.originalOccurrenceId,
  );
  const attempt = matching[0];
  if (
    matching.length !== 1 ||
    attempt?.attemptedAt !== facts.attemptedAt ||
    attempt.contentHash !== facts.contentHash
  )
    throw new Error("Absence resolution original attempt mismatch");
  return attempt;
}

function committedResolution(
  request: PromotionAbsenceResolution,
  attempt: PromotionAttempt,
  audit: z.infer<typeof Audit> | undefined,
  expected: ReturnType<typeof resolutionOutcome> & { auditKey: string },
) {
  const marker = attempt.operatorResolution;
  if (marker === undefined) return false;
  if (
    audit?.decision !== expected.auditDecision ||
    attempt.status !== expected.decision ||
    attempt.receiptUrl !== expected.receiptUrl ||
    (expected.settledAt !== null && attempt.settledAt !== expected.settledAt) ||
    attempt.settledAt === null ||
    marker.resolutionId !== request.resolutionId ||
    marker.evidenceSha256 !== request.evidenceSha256 ||
    marker.auditKey !== expected.auditKey ||
    marker.auditSha256 !== sha256(JSON.stringify(audit)) ||
    audit.evidenceJson !== request.evidenceJson ||
    (request.expectedStateEtag !== undefined &&
      request.expectedStateEtag !== audit.expectedStateEtag)
  )
    throw new Error(
      "Absence resolution readback does not match committed evidence",
    );
  return true;
}

function assertPreparedAudit(
  audit: z.infer<typeof Audit>,
  request: PromotionAbsenceResolution,
  etag: string,
  decision: z.infer<typeof Audit>["decision"],
) {
  if (
    audit.decision !== decision ||
    audit.resolutionId !== request.resolutionId ||
    audit.targetId !== request.targetId ||
    audit.expectedStateEtag !== etag ||
    audit.evidenceSha256 !== request.evidenceSha256 ||
    audit.evidenceJson !== request.evidenceJson
  )
    throw new Error(
      "Prepared absence audit differs from the reviewed decision",
    );
}

async function validateResolutionEvidence(
  input: ResolutionInput,
  facts: ResolutionEvidence,
  attempt: PromotionAttempt,
  owners: z.infer<typeof ClosedOwner>[],
) {
  if (
    owners.some(
      (owner) =>
        Date.parse(owner.closedAt) > Date.parse(facts.observation.observedAt),
    )
  )
    throw new Error(
      "Absence observation predates an owning execution's closure",
    );
  const originalOwner = owners.find(
    (owner) => owner.occurrenceId === facts.originalOccurrenceId,
  );
  if (originalOwner === undefined)
    throw new Error("Absence resolution original owner is missing");
  if ("decision" in facts) {
    if (input.readBuzzActivityWindow === undefined)
      throw new Error("Bump receipt requires native Temporal Activity history");
    const workflowId = `storm-promotion/${facts.targetId}`;
    const runId = originalOwner.occurrenceId.slice(workflowId.length + 1);
    const activityWindow = await input.readBuzzActivityWindow(
      workflowId,
      runId,
    );
    if (facts.targetId === BUILTBYBIT_TARGET_ID)
      return {
        entity: facts.entity,
        ...(await verifyBuiltByBitReceiptEvidence({
          evidence: facts,
          attempt,
          activityWindow,
          store: input.store,
          target: input.target,
        })),
      };
    validateBuzzReceiptEvidence({
      evidence: facts,
      attempt,
      activityWindow,
      now: input.now(),
    });
  }
  return facts.action === "repost"
    ? await verifyRedditPreSubmitAbsence({
        facts,
        target: input.target,
        attempt,
        store: input.store,
        originalClosedAt: originalOwner.closedAt,
      })
    : { entity: facts.entity, watermark: facts.observation.lastActionAt };
}

/** No browser, model, external publication, state initialization, or CAS retries. */
export async function resolvePromotionAbsence(input: ResolutionInput) {
  const parsed = PromotionAbsenceResolutionSchema.safeParse(input.request);
  if (!parsed.success) throw new Error("Invalid absence resolution request");
  const request = parsed.data;
  if (input.namespace !== request.namespace)
    throw new Error("Absence resolution namespace mismatch");
  const facts = evidence(request, input.target, request.namespace);
  const outcome = resolutionOutcome(facts);
  if (Date.parse(facts.observation.observedAt) > input.now())
    throw new Error("Absence observation is in the future");
  const key = `targets/${request.targetId}.json`;
  const current = await input.store.read(key, PromotionStateSchema);
  if (current?.value.targetId !== request.targetId)
    throw new Error("Absence resolution target state is missing or mismatched");
  const state = current.value;
  const attempt = originalAttempt(state, facts);
  const auditKey = `${outcome.directory}/${request.targetId}/${encodeURIComponent(facts.originalOccurrenceId)}/${request.resolutionId}.json`;
  const oldAudit = await input.store.read(auditKey, Audit);
  if (
    committedResolution(request, attempt, oldAudit?.value, {
      ...outcome,
      auditKey,
    })
  ) {
    return {
      status: "already-applied",
      resolutionId: request.resolutionId,
      evidenceSha256: request.evidenceSha256,
      paused: state.paused,
    };
  }
  if (
    attempt.status !== "uncertain" ||
    state.attempts.filter((a) => a.status === "uncertain").length !== 1
  )
    throw new Error(
      "Absence resolution requires exactly one original uncertain attempt",
    );
  if (
    request.expectedStateEtag !== undefined &&
    request.expectedStateEtag !== current.etag
  )
    throw new Error("Absence resolution reviewed state ETag changed");
  const owners = await closedOwners(
    request,
    state,
    facts.originalOccurrenceId,
    input.readOwner,
  );
  const decisionEvidence = await validateResolutionEvidence(
    input,
    facts,
    attempt,
    owners,
  );
  const plan = {
    namespace: request.namespace,
    targetId: request.targetId,
    originalOccurrenceId: facts.originalOccurrenceId,
    resolutionId: request.resolutionId,
    expectedStateEtag: current.etag,
    evidenceSha256: request.evidenceSha256,
    decision: outcome.decision,
    paused: true,
    ...decisionEvidence,
    observedAt: facts.observation.observedAt,
    closedOwners: owners,
  };
  if (oldAudit !== undefined)
    assertPreparedAudit(
      oldAudit.value,
      request,
      current.etag,
      outcome.auditDecision,
    );
  if (!request.apply)
    return { status: "plan", ...plan, prepared: oldAudit !== undefined };
  const audit =
    oldAudit?.value ??
    Audit.parse({
      version: 1,
      decision: outcome.auditDecision,
      resolutionId: request.resolutionId,
      targetId: request.targetId,
      expectedStateEtag: current.etag,
      evidenceSha256: request.evidenceSha256,
      evidenceJson: request.evidenceJson,
      preparedAt: new Date(input.now()).toISOString(),
      closedOwners: owners,
    });
  assertPreparedAudit(audit, request, current.etag, outcome.auditDecision);
  if (
    oldAudit === undefined &&
    !(await input.store.put(auditKey, audit, undefined))
  )
    throw new Error(
      "Absence audit creation conflicted; inspect before continuing",
    );
  const auditSha256 = sha256(JSON.stringify(audit));
  const next = PromotionStateSchema.parse({
    ...state,
    paused: true,
    lock: null,
    blockedReason: outcome.blockedReason,
    attempts: state.attempts.map((a) =>
      a.occurrenceId === facts.originalOccurrenceId
        ? {
            ...a,
            status: outcome.decision,
            settledAt: outcome.settledAt ?? new Date(input.now()).toISOString(),
            receiptUrl: outcome.receiptUrl,
            operatorResolution: {
              resolutionId: request.resolutionId,
              evidenceSha256: request.evidenceSha256,
              auditKey,
              auditSha256,
            },
          }
        : a,
    ),
  });
  if (!(await input.store.put(key, next, current.etag)))
    throw new Error(
      "Absence resolution CAS conflicted; prepared audit is not applied",
    );
  return { status: "applied", ...plan, auditSha256 };
}
