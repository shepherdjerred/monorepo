import { expect, it } from "vitest";
import {
  PROMOTION_REDDIT_ABSENCE_ATTESTATION,
  type PromotionAbsenceEvidence,
} from "@shepherdjerred/ops-model/promotion/absence-resolution.ts";
import type {
  PromotionObservation,
  PromotionTarget,
} from "#shared/promotion/model.ts";
import {
  fixture,
  hash,
  latestRun,
  originalRun,
  target,
} from "./absence-resolution.fixture.ts";

const redditTarget: PromotionTarget = {
  ...target,
  id: "reddit-mcservers",
  url: "https://old.reddit.com/r/mcservers/",
  account: "reddit",
  hosts: ["old.reddit.com", "www.reddit.com"],
  action: "repost",
  content: "reddit-mcservers",
};
const noClick =
  "Previous browser mutation is uncertain; inspect instead of writing again";
const occlusion =
  'Promotion browser /tabs/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/action HTTP 500: {"code":"action_failed","error":"action click: element is occluded: top=div","retryable":true}\n';

function step(
  endpoint: string,
  action: string | null = null,
  ref: string | null = null,
  error: string | null = null,
) {
  return { endpoint, action, ref, error };
}

function redditFixture() {
  const f = fixture();
  const prefix = `storm-promotion/${redditTarget.id}/`;
  const occurrenceId = `${prefix}${originalRun}`;
  const attempt = f.state.attempts[0];
  if (attempt === undefined) throw new Error("Missing test attempt");
  const baseline: PromotionObservation = {
    id: "00000000-0000-4000-8000-000000000004",
    url: "https://old.reddit.com/r/mcservers/submit?selftext=true",
    capturedAt: "2026-01-01T11:59:57.000Z",
    text: JSON.stringify({
      snapshot: {
        nodes: [
          {
            ref: "e340",
            role: "StaticText",
            name: "Choose A Flair",
            depth: 9,
          },
          { ref: "e341", role: "StaticText", name: "(none)", depth: 11 },
          {
            ref: "e342",
            role: "button",
            name: "select",
            depth: 10,
            tag: "button",
          },
          {
            ref: "e354",
            role: "button",
            name: "SUBMIT",
            depth: 6,
            tag: "button",
          },
        ],
        untrustedContent: true,
      },
      scope: {},
    }),
  };
  Object.assign(attempt, {
    occurrenceId,
    contentHash: hash(""),
    contentExcerpt: null,
    beforeSubmission: [baseline],
  });
  f.state.targetId = redditTarget.id;
  f.state.lock = {
    occurrenceId: `${prefix}${latestRun}`,
    acquiredAt: "2026-01-01T12:01:00.000Z",
  };
  f.rows.set(`targets/${redditTarget.id}.json`, {
    value: f.state,
    etag: '"reviewed"',
  });
  const audit = {
    targetId: redditTarget.id,
    completedAt: "2026-01-01T12:01:39.000Z",
    result: { status: "blocked", performedAction: false, receipt: null },
    browserTrace: [
      step("navigate"),
      step("snapshot"),
      step("action", "click", "e342", occlusion),
      step("snapshot"),
      step("screenshot"),
      step("control-state"),
      step("action", "click", "e429", noClick),
      step("navigate"),
      step("snapshot"),
      step("control-state", null, null, "The reference has expired"),
      step("action", "scroll"),
      step("action", "click", "e342", noClick),
    ],
  };
  const auditKey = `runs/${encodeURIComponent(occurrenceId)}.json`;
  const evidence: Extract<PromotionAbsenceEvidence, { action: "repost" }> = {
    version: 1,
    namespace: "prod",
    targetId: redditTarget.id,
    action: "repost",
    originalOccurrenceId: occurrenceId,
    attemptedAt: attempt.attemptedAt,
    contentHash: attempt.contentHash,
    observation: {
      basis: "reddit-pre-submit-occlusion",
      observedAt: "2026-01-01T12:03:00.000Z",
      runAuditSha256: hash(JSON.stringify(audit)),
      composerSnapshotSha256: hash(baseline.text),
    },
    review: {
      reference: "AI365",
      attestation: PROMOTION_REDDIT_ABSENCE_ATTESTATION,
    },
  };
  const execute = (overrides?: Partial<typeof f.request>) => {
    f.rows.set(auditKey, { value: audit, etag: '"audit"' });
    const evidenceJson = JSON.stringify(evidence);
    return f.execute(
      {
        targetId: redditTarget.id,
        evidenceJson,
        evidenceSha256: hash(evidenceJson),
        ...overrides,
      },
      redditTarget,
    );
  };
  return { ...f, execute, audit, attempt, baseline, evidence };
}

it("plans and commits the reviewed no-action from the archived Reddit proof", async () => {
  const f = redditFixture();
  await expect(f.execute()).resolves.toMatchObject({
    status: "plan",
    decision: "no-action",
    paused: true,
    basis: "reddit-pre-submit-occlusion",
    originalOccurrenceId: f.attempt.occurrenceId,
  });
  expect(f.writes).toEqual([]);
  await expect(f.execute({ apply: true })).resolves.toMatchObject({
    status: "applied",
    paused: true,
  });
  expect(f.rows.get("targets/reddit-mcservers.json")?.value).toMatchObject({
    paused: true,
    lock: null,
    attempts: [
      { status: "no-action", contentHash: hash(""), receiptUrl: null },
    ],
  });
  await expect(f.execute()).resolves.toMatchObject({
    status: "already-applied",
  });
});

const refusal = (body: object, status = 422) =>
  `Promotion browser /v1/tabs/tab_0a1b2c3d-4e5/action HTTP ${String(status)}: ${JSON.stringify(body)}`;
const currentOcclusion = {
  error: "action click: element is occluded: top=div",
  code: "element_occluded",
  retryable: true,
  dispatched: false,
};

it("accepts the current browser's proof that nothing was clicked", async () => {
  const f = redditFixture();
  f.audit.browserTrace[2] = step(
    "action",
    "click",
    "e342",
    refusal(currentOcclusion),
  );
  f.evidence.observation.runAuditSha256 = hash(JSON.stringify(f.audit));
  await expect(f.execute()).resolves.toMatchObject({ decision: "no-action" });
});

it.each([
  refusal({ ...currentOcclusion, dispatched: true }),
  refusal({ ...currentOcclusion, dispatched: undefined }),
  refusal({ ...currentOcclusion, code: "action_unconfirmed" }),
  refusal(currentOcclusion, 500),
])("rejects a current error that proves less: %s", async (error) => {
  const f = redditFixture();
  f.audit.browserTrace[2] = step("action", "click", "e342", error);
  f.evidence.observation.runAuditSha256 = hash(JSON.stringify(f.audit));
  await expect(f.execute({ apply: true })).rejects.toThrow(
    /pre-submit archive/,
  );
  expect(f.writes).toEqual([]);
});

it.each([
  ["a submit control", step("action", "click", "e354", occlusion)],
  ["a timeout", step("action", "click", "e342", "browser timeout")],
  ["a successful mutation", step("action", "click", "e342")],
])("rejects %s as the first archived click", async (_name, badStep) => {
  const f = redditFixture();
  f.audit.browserTrace[2] = badStep;
  f.evidence.observation.runAuditSha256 = hash(JSON.stringify(f.audit));
  await expect(f.execute({ apply: true })).rejects.toThrow(
    /pre-submit archive/,
  );
  expect(f.writes).toEqual([]);
});

it.each([
  step("action", "click", "e354"),
  step("action", "fill", "e319"),
  step("action", "press", "e354"),
  step("navigate", null, null, "unrecognized failure"),
  step("unknown"),
])("rejects possible later mutation %j", async (badStep) => {
  const f = redditFixture();
  f.audit.browserTrace.push(badStep);
  f.evidence.observation.runAuditSha256 = hash(JSON.stringify(f.audit));
  await expect(f.execute({ apply: true })).rejects.toThrow(
    /pre-submit archive/,
  );
  expect(f.writes).toEqual([]);
});

it("rejects a changed archived run and composer taken after the attempt", async () => {
  const changed = redditFixture();
  changed.audit.browserTrace.push(step("snapshot"));
  await expect(changed.execute()).rejects.toThrow(/differs from reviewed/);
  const later = redditFixture();
  later.baseline.capturedAt = later.attempt.attemptedAt;
  await expect(later.execute()).rejects.toThrow(/empty composer snapshot/);
});
