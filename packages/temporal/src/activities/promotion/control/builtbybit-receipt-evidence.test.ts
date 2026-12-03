import {
  BUILTBYBIT_TARGET_ID,
  BUILTBYBIT_TARGET_URL,
  BUILTBYBIT_THREAD_ID,
  BUILTBYBIT_THREAD_TITLE,
} from "@shepherdjerred/ops-model/promotion/bump-receipt-evidence.ts";
import { describe, expect, it } from "vitest";
import { promotionDiagnosticKey } from "#activities/promotion/publication/diagnostic.ts";
import {
  initialPromotionState,
  PromotionStateSchema,
} from "#shared/promotion/model.ts";
import {
  fixture,
  hash,
  latestRun,
  originalRun,
  target,
} from "./absence-resolution.fixture.ts";
import { resolvePromotionAbsence } from "./absence-resolution.ts";

const workflowId = `storm-promotion/${BUILTBYBIT_TARGET_ID}`;
const occurrenceId = `${workflowId}/${originalRun}`;
const targetKey = `targets/${BUILTBYBIT_TARGET_ID}.json`;
const diagnosticKey = promotionDiagnosticKey(occurrenceId);
const attemptedAt = "2026-11-29T20:06:30.312Z";
const confirmedAt = "2026-11-29T20:06:33.494Z";
const observedAt = "2026-11-29T20:10:00.000Z";
const window = {
  startedAt: "2026-11-29T20:06:07.144Z",
  completedAt: "2026-11-29T20:06:42.872Z",
  workflowClosedAt: "2026-11-29T20:06:42.891Z",
};

const title = {
  ref: "e10",
  role: "heading",
  tag: "h1",
  name: BUILTBYBIT_THREAD_TITLE,
};
const bump = { ref: "e133", role: "link", name: "Bump", tag: "a" };
const toast = {
  ref: "e508",
  role: "StaticText",
  name: "Thread Bumped",
  depth: 5,
};
function observationText(nodes: object[]) {
  return JSON.stringify({
    snapshot: { untrustedContent: true, nodes },
    scope: {},
  });
}
const baseline = {
  id: "c40aeb30-34cf-4b20-965e-cee967d2c6a7",
  url: BUILTBYBIT_TARGET_URL,
  capturedAt: "2026-11-29T20:06:18.033Z",
  text: observationText([title, bump]),
};

function settlementFixture() {
  const base = fixture();
  const state = initialPromotionState(BUILTBYBIT_TARGET_ID, 1200);
  state.lock = {
    occurrenceId: `${workflowId}/${latestRun}`,
    acquiredAt: "2026-11-29T20:07:02.967Z",
  };
  state.attempts.push({
    occurrenceId,
    attemptedAt,
    contentHash: hash(""),
    contentExcerpt: null,
    status: "uncertain",
    settledAt: null,
    receiptUrl: null,
    evidenceKey: null,
    beforeSubmission: [baseline],
  });
  const archive = {
    error: "Receipt requires exact browser readback",
    draft: {
      status: "verified",
      performedAction: true,
      receipt: { status: "verified", observationId: "o2", ref: toast.ref },
    },
    observations: [
      baseline,
      {
        ...baseline,
        id: "dcb4428b-a15a-4a1d-b626-e92db3d51939",
        capturedAt: confirmedAt,
        text: observationText([title, bump, toast]),
      },
    ],
    browserTrace: [
      { endpoint: "navigate", action: null, ref: null, error: null },
      { endpoint: "snapshot", action: null, ref: null, error: null },
      { endpoint: "control-state", action: null, ref: null, error: null },
      { endpoint: "attr", action: null, ref: null, error: null },
      { endpoint: "action", action: "click", ref: bump.ref, error: null },
      { endpoint: "snapshot", action: null, ref: null, error: null },
    ],
  };
  const digest = hash(JSON.stringify(archive, null, 2));
  const evidence = {
    version: 1,
    namespace: "prod",
    targetId: BUILTBYBIT_TARGET_ID,
    action: "bump",
    decision: "verified",
    originalOccurrenceId: occurrenceId,
    attemptedAt,
    contentHash: hash(""),
    entity: { id: BUILTBYBIT_THREAD_ID, url: BUILTBYBIT_TARGET_URL },
    observation: {
      basis: "archived-native-bump",
      observedAt,
      lastActionAt: confirmedAt,
      diagnosticSha256: digest,
    },
    review: { reference: "AI-1150" },
  };
  base.rows.set(targetKey, {
    value: state,
    etag: base.request.expectedStateEtag,
  });
  const saveArchive = (value: unknown) =>
    base.rows.set(diagnosticKey, { value, etag: '"diagnostic"' });
  saveArchive(archive);
  const resolve = (apply = false, diagnosticSha256 = digest) => {
    const evidenceJson = JSON.stringify({
      ...evidence,
      observation: { ...evidence.observation, diagnosticSha256 },
    });
    return resolvePromotionAbsence({
      request: {
        ...base.request,
        operation: "resolve-bump-receipt",
        targetId: BUILTBYBIT_TARGET_ID,
        evidenceJson,
        evidenceSha256: hash(evidenceJson),
        apply,
      },
      target: {
        ...target,
        id: BUILTBYBIT_TARGET_ID,
        account: "builtbybit",
        url: BUILTBYBIT_TARGET_URL,
        hosts: ["builtbybit.com"],
      },
      namespace: "prod",
      store: base.store,
      now: () => Date.parse(observedAt),
      readOwner: (selectedWorkflow, runId = latestRun) =>
        Promise.resolve({
          ...base.owner,
          workflowId: selectedWorkflow,
          runId,
          closedAt:
            runId === originalRun
              ? window.workflowClosedAt
              : "2026-11-29T20:08:35.447Z",
        }),
      readBuzzActivityWindow: (selectedWorkflow, selectedRun) => {
        expect([selectedWorkflow, selectedRun]).toEqual([
          workflowId,
          originalRun,
        ]);
        return Promise.resolve(window);
      },
    });
  };
  return { base, archive, digest, resolve, saveArchive };
}

describe("reviewed BuiltByBit native bump settlement", () => {
  it("plans without writes, commits the exact receipt and reads back idempotently", async () => {
    const { base, resolve } = settlementFixture();
    expect(await resolve()).toMatchObject({
      status: "plan",
      decision: "verified",
      basis: "archived-native-bump",
    });
    expect(base.writes).toEqual([]);
    expect(await resolve(true)).toMatchObject({
      status: "applied",
      paused: true,
    });
    const state = PromotionStateSchema.parse(base.rows.get(targetKey)?.value);
    expect(state).toMatchObject({
      paused: true,
      lock: null,
      attempts: [
        {
          occurrenceId,
          status: "verified",
          receiptUrl: BUILTBYBIT_TARGET_URL,
          settledAt: confirmedAt,
          operatorResolution: {
            auditKey: expect.stringMatching(
              /^receipt-resolutions\/builtbybit\//,
            ),
          },
        },
      ],
    });
    expect(await resolve()).toMatchObject({ status: "already-applied" });
    expect(base.writes).toHaveLength(2);
  });

  it("blocks a changed diagnostic even when the selected old observation still exists", async () => {
    const { archive, saveArchive, resolve, base } = settlementFixture();
    saveArchive({ ...archive, additional: "changed" });
    await expect(resolve(true)).rejects.toThrow(
      "differs from reviewed evidence",
    );
    expect(base.writes).toEqual([]);
  });

  it("rejects a matching hash when a second click is present", async () => {
    const { archive, saveArchive, resolve, base } = settlementFixture();
    const extra = {
      endpoint: "action",
      action: "click",
      ref: bump.ref,
      error: null,
    };
    archive.browserTrace.splice(4, 0, extra);
    saveArchive(archive);
    await expect(
      resolve(true, hash(JSON.stringify(archive, null, 2))),
    ).rejects.toThrow("one native bump click");
    expect(base.writes).toEqual([]);
  });

  it("requires the exact source thread rather than a matching quote on a different page", async () => {
    const { archive, saveArchive, resolve, base } = settlementFixture();
    const [before] = archive.observations;
    const changed = {
      ...archive,
      observations: [
        before,
        {
          ...baseline,
          url: new URL(
            "/forums/general-discussion/server-showcase/",
            BUILTBYBIT_TARGET_URL,
          ).href,
        },
      ],
    };
    saveArchive(changed);
    await expect(
      resolve(true, hash(JSON.stringify(changed, null, 2))),
    ).rejects.toThrow();
    expect(base.writes).toEqual([]);
  });

  it("rejects a matching digest if the native confirmation node is absent", async () => {
    const { archive, saveArchive, resolve, base } = settlementFixture();
    const [before, after] = archive.observations;
    const changed = {
      ...archive,
      observations: [
        before,
        { ...after, text: observationText([title, bump]) },
      ],
    };
    saveArchive(changed);
    await expect(
      resolve(true, hash(JSON.stringify(changed, null, 2))),
    ).rejects.toThrow("prove native Thread Bumped confirmation");
    expect(base.writes).toEqual([]);
  });

  it("requires the immutable baseline from the original effect checkpoint", async () => {
    const { archive, saveArchive, resolve, base } = settlementFixture();
    const [before, after] = archive.observations;
    const changed = {
      ...archive,
      observations: [
        { ...before, id: "c3435771-a08f-4d7f-b51c-e38d28992efe" },
        after,
      ],
    };
    saveArchive(changed);
    await expect(
      resolve(true, hash(JSON.stringify(changed, null, 2))),
    ).rejects.toThrow("original effect checkpoint");
    expect(base.writes).toEqual([]);
  });
});
