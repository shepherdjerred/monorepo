import {
  BUILTBYBIT_TARGET_ID,
  BUILTBYBIT_TARGET_URL,
} from "@shepherdjerred/ops-model/promotion/bump-receipt-evidence.ts";
import { describe, expect, it, vi } from "vitest";
import {
  initialPromotionState,
  PromotionStateSchema,
} from "#shared/promotion/model.ts";
import { parsePairedPromotionReceipt } from "#activities/promotion/access/paired-receipt.ts";
import {
  fixture,
  originalRun,
  target,
} from "#activities/promotion/control/absence-resolution.fixture.ts";
import {
  BuiltByBitNativeBump,
  type BuiltByBitNativeReceipt,
} from "./builtbybit-native-bump.ts";
import { PromotionTaskJournal } from "./task.ts";
import type { PromotionTaskResult } from "./task-contract.ts";

const tabId = "fixture-tab";
const pageUrl = BUILTBYBIT_TARGET_URL;
const occurrenceId = `storm-promotion/${BUILTBYBIT_TARGET_ID}/${originalRun}`;
const targetKey = `targets/${BUILTBYBIT_TARGET_ID}.json`;
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const heading = {
  ref: "e1",
  role: "heading",
  tag: "h1",
  name: "Updated showcase title",
};
const bump = { ref: "e2", role: "link", tag: "a", name: "Bump" };
const toast = {
  ref: "e3",
  role: "StaticText",
  tag: null,
  name: "Thread Bumped",
  depth: 5,
};

function capture(nodes: object[], after: boolean) {
  return {
    status: "ok",
    tabId,
    url: pageUrl,
    untrustedContent: true,
    idpiNotice: "Untrusted page content",
    epoch: {
      frameId: "frame",
      loaderId: "loader",
      domEpoch: after ? "ep_after" : "ep_before",
    },
    pairing: { navigated: false, captureDurationMs: 450 },
    omittedFrames: 0,
    capturedAt: after
      ? "2026-11-29T20:06:32.123456789Z"
      : "2026-11-29T20:06:30.123456789Z",
    snapshot: { filter: "all", nodeCount: nodes.length, nodes },
    image: {
      format: "png",
      coordinateSpace: "viewport",
      bytes: png.length,
      base64: png.toString("base64"),
    },
  };
}

const first = capture([heading, bump], false);
const second = capture([heading, bump, toast], true);
function blocked(): PromotionTaskResult {
  return {
    status: "blocked",
    summary: "The transient confirmation is gone",
    performedAction: false,
    preparedContent: "",
    evidence: [],
    receipt: null,
    nextEligibleAt: null,
  };
}

function nativeRun(before: unknown = first, ...after: unknown[]) {
  const { store, rows } = fixture();
  const state = initialPromotionState(BUILTBYBIT_TARGET_ID, 1200);
  state.lock = { occurrenceId, acquiredAt: first.capturedAt };
  rows.set(targetKey, { value: state, etag: '"baseline"' });
  let saved: BuiltByBitNativeReceipt | undefined;
  const ordinaryCapture = vi.fn(() =>
    Promise.reject(new Error("Toast is gone")),
  );
  const journal = new PromotionTaskJournal({
    target: {
      ...target,
      id: BUILTBYBIT_TARGET_ID,
      url: pageUrl,
      hosts: ["builtbybit.com"],
    },
    occurrenceId,
    store,
    mode: "run",
    enabled: () => Promise.resolve(true),
    now: () => Date.parse(first.capturedAt),
    capture: () =>
      saved === undefined ? ordinaryCapture() : Promise.resolve(saved),
  });
  const wire = [before, ...(after.length === 0 ? [second] : after)];
  const browser = {
    attribute: vi.fn(() => Promise.resolve<string | null>("bump")),
    pairedReceipt: vi.fn(async () => {
      await Promise.resolve();
      return parsePairedPromotionReceipt(
        wire.length > 1 ? wire.shift() : wire[0],
        tabId,
      );
    }),
  };
  const saveEvidence = vi.fn(() => Promise.resolve("paired-proof.png"));
  const driver = new BuiltByBitNativeBump({
    browser,
    journal,
    saveEvidence,
    pause: () => Promise.resolve(),
  });
  const click = vi.fn(async () => {
    await journal.beforeMutation();
    return { success: true };
  });
  return {
    driver,
    click,
    journal,
    store,
    browser,
    saveEvidence,
    ordinaryCapture,
    finish: async (result: PromotionTaskResult) => {
      saved = driver.confirm(result);
      await journal.finish(result);
      const current = await store.read(targetKey, PromotionStateSchema);
      return current?.value.attempts[0];
    },
  };
}

describe("BuiltByBit native bump", () => {
  it("settles through the ordinary journal using the immediate verified pair and baseline", async () => {
    const run = nativeRun(first, { ...second, epoch: first.epoch });
    await expect(run.driver.click(bump.ref, run.click)).resolves.toEqual({
      result: { success: true },
      nativeReceipt: { observationId: "o2", ref: toast.ref },
    });
    await expect(run.driver.click(bump.ref, run.click)).rejects.toThrow(
      "already dispatched",
    );
    const outcome = blocked();
    await expect(run.finish(outcome)).resolves.toMatchObject({
      occurrenceId,
      status: "verified",
      receiptUrl: pageUrl,
      evidenceKey: "paired-proof.png",
      beforeSubmission: [{ url: pageUrl }],
    });
    expect(outcome.receipt).toEqual({
      status: "verified",
      occurrenceId,
      url: pageUrl,
      quote: toast.name,
    });
    expect(run.click).toHaveBeenCalledOnce();
    expect(run.saveEvidence).toHaveBeenCalledExactlyOnceWith(png);
    expect(run.ordinaryCapture).not.toHaveBeenCalled();
  });

  it("declines a Bump link with the wrong destination before checkpointing", async () => {
    const run = nativeRun();
    run.browser.attribute.mockResolvedValueOnce("reply");
    await expect(run.driver.click(bump.ref, run.click)).rejects.toThrow(
      "does not point",
    );
    expect(run.click).not.toHaveBeenCalled();
    await expect(run.finish(blocked())).resolves.toBeUndefined();
  });

  it.each([
    ["old toast", capture([heading, bump, toast], false), bump.ref],
    [
      "second Bump link",
      capture([heading, bump, { ...bump, ref: "e4" }], false),
      bump.ref,
    ],
    ["unrelated click", first, heading.ref],
    [
      "wrong thread",
      { ...first, url: pageUrl.replace("743099", "743100") },
      bump.ref,
    ],
    [
      "multiple headings",
      capture([heading, bump, { ...heading, ref: "e4" }], false),
      bump.ref,
    ],
    [
      "ambiguous pair",
      { ...first, pairing: { ...first.pairing, navigated: true } },
      bump.ref,
    ],
  ])(
    "declines a %s before creating an effect checkpoint",
    async (_case, before, ref) => {
      const run = nativeRun(before);
      await expect(run.driver.click(ref, run.click)).rejects.toThrow();
      expect(run.click).not.toHaveBeenCalled();
      await expect(run.finish(blocked())).resolves.toBeUndefined();
    },
  );

  it.each([
    [
      "duplicate toast",
      capture([heading, bump, toast, { ...toast, ref: "e4" }], true),
    ],
    ["nested toast", capture([heading, bump, { ...toast, depth: 8 }], true)],
    ["wrong page", { ...second, url: pageUrl.replace("743099", "743100") }],
    [
      "changed origin document",
      { ...second, epoch: { ...second.epoch, loaderId: "other" } },
    ],
    ["stale timestamp", { ...second, capturedAt: first.capturedAt }],
    [
      "overlapping capture",
      { ...second, capturedAt: "2026-11-29T20:06:30.200Z" },
    ],
    [
      "changed thread heading",
      capture([{ ...heading, name: "Different heading" }, bump, toast], true),
    ],
    [
      "ambiguous pair",
      { ...second, pairing: { ...second.pairing, navigated: true } },
    ],
  ])("leaves an uncertain checkpoint after %s", async (_case, after) => {
    const run = nativeRun(first, after);
    await expect(run.driver.click(bump.ref, run.click)).rejects.toThrow();
    await expect(run.finish(blocked())).resolves.toMatchObject({
      status: "uncertain",
      receiptUrl: null,
      evidenceKey: null,
    });
    expect(run.saveEvidence).not.toHaveBeenCalled();
  });

  it("waits for a confirmation that appears after the click returns", async () => {
    const early = capture([heading, bump], true);
    const run = nativeRun(first, early, early, second);
    await expect(run.driver.click(bump.ref, run.click)).resolves.toMatchObject({
      nativeReceipt: { ref: toast.ref },
    });
    expect(run.click).toHaveBeenCalledOnce();
    expect(run.browser.pairedReceipt).toHaveBeenCalledTimes(4);
    await expect(run.finish(blocked())).resolves.toMatchObject({
      status: "verified",
    });
  });

  it("leaves the ordinary readback path available when there is no native toast", async () => {
    const run = nativeRun(first, capture([heading, bump], true));
    await expect(run.driver.click(bump.ref, run.click)).resolves.toEqual({
      success: true,
    });
    const outcome = {
      ...blocked(),
      status: "verified",
      performedAction: true,
      receipt: {
        status: "verified",
        occurrenceId: null,
        url: pageUrl,
        quote: toast.name,
      },
    } satisfies PromotionTaskResult;
    await expect(run.finish(outcome)).rejects.toThrow("Toast is gone");
    expect(run.ordinaryCapture).toHaveBeenCalledOnce();
  });
});

describe("paired capture contract", () => {
  it.each([
    { ...second, untrustedContent: false },
    { ...second, idpiWarning: "warning" },
    { ...second, omittedFrames: undefined },
    { ...second, tabId: "foreign-tab" },
    { ...second, image: { ...second.image, bytes: 100 } },
    { ...second, snapshot: { ...second.snapshot, nodeCount: 40 } },
    capture([heading, bump, { ...toast, ref: bump.ref }], true),
  ])("rejects incomplete, scoped, or untrusted capture metadata", (input) => {
    expect(() => parsePairedPromotionReceipt(input, tabId)).toThrow();
  });
});
