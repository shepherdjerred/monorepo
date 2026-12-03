import {
  BUZZ_LISTING_URL,
  BUZZ_PROMOTION_TARGET_ID,
  BUZZ_RECEIPT_ATTESTATION,
  BuzzReceiptEvidenceSchema,
} from "@shepherdjerred/ops-model/promotion/buzz-receipt-evidence.ts";
import { describe, expect, it } from "vitest";
import {
  initialPromotionState,
  PromotionStateSchema,
} from "#shared/promotion/model.ts";
import {
  fixture,
  hash,
  latestRun,
  target,
} from "./absence-resolution.fixture.ts";
import { resolvePromotionAbsence } from "./absence-resolution.ts";
import { validateBuzzReceiptEvidence } from "./buzz-receipt-evidence.ts";

const attempt = {
  occurrenceId:
    "storm-promotion/minecraftserver-buzz/01a1dba5-4925-7348-a562-d404d1bc8b60",
  attemptedAt: "2026-11-14T20:00:32.585Z",
  contentHash: "a".repeat(64),
};
const receipt = {
  version: 1,
  namespace: "prod",
  targetId: BUZZ_PROMOTION_TARGET_ID,
  action: "bump",
  decision: "verified",
  originalOccurrenceId: attempt.occurrenceId,
  attemptedAt: attempt.attemptedAt,
  contentHash: attempt.contentHash,
  entity: {
    id: "6a4580d4-1b98-4583-932c-8b7a2e294158",
    name: "The Storm",
    slug: "the-storm",
    url: BUZZ_LISTING_URL,
  },
  observation: {
    pageUrl: BUZZ_LISTING_URL,
    observedAt: "2026-11-28T18:07:41.000Z",
    basis: "last-bump-watermark",
    field: "last_bumped_at",
    lastActionAt: "2026-11-14T20:01:09.869Z",
    officialSource: { url: BUZZ_LISTING_URL, sha256: "b".repeat(64) },
    scopedObservationSha256: "c".repeat(64),
  },
  review: {
    reference: "AI-1",
    attestation: BUZZ_RECEIPT_ATTESTATION,
    attributionSha256: "d".repeat(64),
  },
};
const activityWindow = {
  startedAt: "2026-11-14T20:00:07.734Z",
  completedAt: "2026-11-14T20:01:22.108Z",
  workflowClosedAt: "2026-11-14T20:01:22.131Z",
};
const now = Date.parse("2026-11-28T18:08:00.000Z");

describe("reviewed Buzz bump receipt", () => {
  it("binds a valid observation to the original attempt and Activity window", () => {
    const evidence = BuzzReceiptEvidenceSchema.parse(receipt);
    expect(() =>
      validateBuzzReceiptEvidence({ evidence, attempt, activityWindow, now }),
    ).not.toThrow();
  });

  it("requires the exact listing, official source and independent attribution", () => {
    const invalid = [
      { ...receipt, targetId: "minecraft-buzz" },
      { ...receipt, entity: { ...receipt.entity, id: "other" } },
      { ...receipt, entity: { ...receipt.entity, name: "A Different Storm" } },
      { ...receipt, entity: { ...receipt.entity, slug: "other" } },
      {
        ...receipt,
        entity: { ...receipt.entity, url: `${BUZZ_LISTING_URL}/` },
      },
      {
        ...receipt,
        observation: {
          ...receipt.observation,
          officialSource: {
            ...receipt.observation.officialSource,
            url: "https://minecraftserver.buzz.example/servers/the-storm",
          },
        },
      },
      {
        ...receipt,
        review: { ...receipt.review, attestation: "Watermark matches" },
      },
      {
        ...receipt,
        review: {
          ...receipt.review,
          attributionSha256: receipt.observation.scopedObservationSha256,
        },
      },
    ];
    for (const value of invalid) {
      expect(BuzzReceiptEvidenceSchema.safeParse(value).success).toBe(false);
    }
  });

  it("rejects a plan for a different occurrence, checkpoint or payload", () => {
    const evidence = BuzzReceiptEvidenceSchema.parse(receipt);
    const mismatches = [
      { ...attempt, occurrenceId: `${attempt.occurrenceId}-other` },
      { ...attempt, attemptedAt: activityWindow.startedAt },
      { ...attempt, contentHash: "e".repeat(64) },
    ];
    for (const original of mismatches) {
      expect(() =>
        validateBuzzReceiptEvidence({
          evidence,
          attempt: original,
          activityWindow,
          now,
        }),
      ).toThrow("original attempt mismatch");
    }
  });

  it.each([
    "2026-11-14T20:00:32.584Z",
    attempt.attemptedAt,
    activityWindow.completedAt,
    "2026-11-14T20:01:22.109Z",
  ])(
    "rejects a watermark outside the original effect window (%s)",
    (lastActionAt) => {
      const evidence = BuzzReceiptEvidenceSchema.parse({
        ...receipt,
        observation: { ...receipt.observation, lastActionAt },
      });
      expect(() =>
        validateBuzzReceiptEvidence({ evidence, attempt, activityWindow, now }),
      ).toThrow("outside the original effect window");
    },
  );

  it.each(["2026-11-14T20:01:22.130Z", "2026-11-28T18:08:00.001Z"])(
    "requires an observation after closure and by the time of review (%s)",
    (observedAt) => {
      const evidence = BuzzReceiptEvidenceSchema.parse({
        ...receipt,
        observation: { ...receipt.observation, observedAt },
      });
      expect(() =>
        validateBuzzReceiptEvidence({ evidence, attempt, activityWindow, now }),
      ).toThrow("outside the review window");
    },
  );
});

function buzzResolutionFixture() {
  const base = fixture();
  const buzzTarget = {
    ...target,
    id: BUZZ_PROMOTION_TARGET_ID,
    url: BUZZ_LISTING_URL,
    account: BUZZ_PROMOTION_TARGET_ID,
    hosts: ["minecraftserver.buzz"],
  };
  const workflowId = `storm-promotion/${buzzTarget.id}`;
  const originalRunId = attempt.occurrenceId.slice(workflowId.length + 1);
  const stateKey = `targets/${buzzTarget.id}.json`;
  const state = initialPromotionState(buzzTarget.id, 1000);
  state.lock = {
    occurrenceId: `${workflowId}/${latestRun}`,
    acquiredAt: "2026-11-15T04:01:57.387Z",
  };
  state.nextEligibleAt = "2026-11-29T17:00:00.000Z";
  state.attempts.push({
    ...attempt,
    status: "uncertain",
    settledAt: null,
    receiptUrl: null,
    evidenceKey: "evidence/buzz/original.png",
    beforeSubmission: [],
  });
  base.rows.set(stateKey, {
    value: state,
    etag: base.request.expectedStateEtag,
  });
  const evidenceJson = JSON.stringify(receipt);
  const request = {
    ...base.request,
    operation: "resolve-bump-receipt",
    targetId: buzzTarget.id,
    evidenceJson,
    evidenceSha256: hash(evidenceJson),
  };
  const readBuzzActivityWindow = (
    nativeWorkflowId: string,
    nativeRunId: string,
  ) => {
    expect({ nativeWorkflowId, nativeRunId }).toEqual({
      nativeWorkflowId: workflowId,
      nativeRunId: originalRunId,
    });
    return Promise.resolve(activityWindow);
  };

  const resolve = (apply: boolean, withTrustedHistory = true) =>
    resolvePromotionAbsence({
      request: { ...request, apply },
      namespace: "prod",
      target: buzzTarget,
      store: base.store,
      now: () => now,
      readOwner: (nativeWorkflowId, nativeRunId = latestRun) =>
        Promise.resolve({
          ...base.owner,
          workflowId: nativeWorkflowId,
          runId: nativeRunId,
          closedAt:
            nativeRunId === originalRunId
              ? activityWindow.workflowClosedAt
              : "2026-11-15T04:03:16.442Z",
        }),
      ...(withTrustedHistory ? { readBuzzActivityWindow } : {}),
    });

  return { base, resolve, state, stateKey };
}

describe("reviewed Buzz bump receipt commitment", () => {
  it("plans, archives and settles the exact original, then reads back either audit", async () => {
    const { base, resolve, state, stateKey } = buzzResolutionFixture();
    expect(await base.execute({ apply: true })).toMatchObject({
      decision: "no-action",
      status: "applied",
    });
    expect(await resolve(false)).toMatchObject({
      status: "plan",
      decision: "verified",
      originalOccurrenceId: attempt.occurrenceId,
      watermark: receipt.observation.lastActionAt,
    });
    expect(base.writes).toHaveLength(2);
    expect(await resolve(true)).toMatchObject({
      status: "applied",
      paused: true,
    });
    const committed = PromotionStateSchema.parse(
      base.rows.get(stateKey)?.value,
    );
    expect(committed).toMatchObject({
      paused: true,
      lock: null,
      nextEligibleAt: state.nextEligibleAt,
      attempts: [
        {
          ...attempt,
          status: "verified",
          receiptUrl: BUZZ_LISTING_URL,
          evidenceKey: "evidence/buzz/original.png",
          settledAt: receipt.observation.lastActionAt,
          operatorResolution: {
            auditKey: expect.stringMatching(/^receipt-resolutions\//),
          },
        },
      ],
    });
    expect(await resolve(false)).toMatchObject({ status: "already-applied" });
    expect(await base.execute()).toMatchObject({ status: "already-applied" });
    expect(base.writes).toHaveLength(4);
  });

  it("refuses to apply without trusted history", async () => {
    const { base, resolve } = buzzResolutionFixture();
    await expect(resolve(true, false)).rejects.toThrow(
      "requires native Temporal Activity history",
    );
    expect(base.writes).toHaveLength(0);
  });
});
