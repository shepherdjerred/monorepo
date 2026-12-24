import { describe, expect, it, vi } from "vitest";
import { WorkflowNotFoundError } from "@temporalio/client";
import { reconcileClosedPromotionOwner } from "./ownership.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import { PromotionTaskJournal } from "#activities/promotion/publication/task.ts";
import {
  promotionDispatchAt,
  promotionRunBlocked,
} from "#shared/promotion/model.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import {
  readPromotionState,
  updatePromotionState,
} from "#activities/promotion/store.ts";

const target = promotionTarget("pmc");

const RUN = "storm-promotion/pmc/run-1";
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
async function uncertain(age: number, news?: string) {
  const store = memoryPromotionStore();
  const state = await updatePromotionState(store, "pmc", (value) => ({
    ...value,
    lock: { occurrenceId: RUN, acquiredAt: ago(age) },
    attempts: [
      {
        occurrenceId: RUN,
        ...(news === undefined ? {} : { newsAssignmentId: news }),
        attemptedAt: ago(age),
        settledAt: null,
        status: "uncertain",
        contentHash: "fixture",
        beforeSubmission: [],
        receiptUrl: null,
        evidenceKey: null,
      },
    ],
  }));
  return { store, state, target };
}
const notFound = (id: string, run: string) =>
  Promise.reject(new WorkflowNotFoundError("Retention expired", id, run));

describe("promotion owner recovery", () => {
  it("holds an uncertain action until its interval passes, then releases it", async () => {
    const recent = await uncertain(23 * HOUR);
    const held = await reconcileClosedPromotionOwner({
      ...recent,
      ownerRunning: () => Promise.resolve(false),
    });
    expect(held.lock).toEqual(recent.state.lock);
    expect(held.attempts[0]?.status).toBe("uncertain");
    expect(held.blockedReason).toContain("uncertain submission");
    expect(promotionRunBlocked(held)).toBe(true);

    const old = await uncertain(25 * HOUR);
    const released = await reconcileClosedPromotionOwner({
      ...old,
      ownerRunning: () => Promise.resolve(false),
    });
    expect(released.lock).toBeNull();
    expect(released.attempts[0]?.status).toBe("unconfirmed");
    expect(released.blockedReason).toBeNull();
    expect(promotionRunBlocked(released)).toBe(false);
    // Settling it now must not start a second wait.
    expect(promotionDispatchAt(target, released)).toBeLessThan(Date.now());
    expect(await readPromotionState(old.store, "pmc")).toEqual(released);
  });
  it("never releases a running or unverifiable owner, however old", async () => {
    const old = await uncertain(25 * HOUR);
    expect(
      await reconcileClosedPromotionOwner({
        ...old,
        ownerRunning: () => Promise.resolve(true),
      }),
    ).toEqual(old.state);
    const unknown = await reconcileClosedPromotionOwner({
      ...old,
      ownerRunning: () => Promise.reject(new Error("Connection unavailable")),
    });
    expect(unknown.lock).toEqual(old.state.lock);
    expect(unknown.attempts[0]?.status).toBe("uncertain");
    expect(unknown.blockedReason).toContain("recheck ownership");
  });
  it("treats deleted history as closed only after a day", async () => {
    const recent = await uncertain(HOUR);
    const held = await reconcileClosedPromotionOwner({
      ...recent,
      ownerRunning: notFound,
    });
    expect(held.lock).toEqual(recent.state.lock);
    expect(held.blockedReason).toContain("history is unavailable");
    const old = await uncertain(15 * 24 * HOUR);
    const released = await reconcileClosedPromotionOwner({
      ...old,
      ownerRunning: notFound,
    });
    expect(released.lock).toBeNull();
    expect(released.attempts[0]?.status).toBe("unconfirmed");
  });
  it("expires an uncertain action that no longer has an owner", async () => {
    const old = await uncertain(25 * HOUR);
    const state = await updatePromotionState(old.store, "pmc", (value) => ({
      ...value,
      lock: null,
    }));
    const ownerRunning = vi.fn<() => Promise<boolean>>();
    const released = await reconcileClosedPromotionOwner({
      ...old,
      state,
      ownerRunning,
    });
    expect(ownerRunning).not.toHaveBeenCalled();
    expect(released.attempts[0]?.status).toBe("unconfirmed");
  });
  it("keeps an unconfirmed action as the submission of its approved news", async () => {
    const old = await uncertain(25 * HOUR, "approved-news");
    const released = await reconcileClosedPromotionOwner({
      ...old,
      ownerRunning: () => Promise.resolve(false),
    });
    await updatePromotionState(old.store, "pmc", (value) => ({
      ...value,
      lock: { occurrenceId: "next", acquiredAt: ago(0) },
    }));
    const journal = new PromotionTaskJournal({
      target,
      store: old.store,
      occurrenceId: "next",
      newsAssignmentId: "approved-news",
      mode: "run",
      enabled: () => Promise.resolve(true),
      now: Date.now,
      capture: vi.fn(),
    });
    expect(released.attempts[0]?.newsAssignmentId).toBe("approved-news");
    await expect(journal.beforeMutation()).rejects.toThrow(
      "Approved news already has a submission checkpoint",
    );
  });
  it("releases a proven closed owner only when no publish intent exists", async () => {
    const store = memoryPromotionStore();
    const state = await updatePromotionState(store, "pmc", (value) => ({
      ...value,
      lock: {
        occurrenceId: "storm-promotion/pmc/run-1",
        acquiredAt: "2026-10-25T00:00:00.000Z",
      },
    }));
    await reconcileClosedPromotionOwner({
      store,
      target,
      state,
      ownerRunning: () => Promise.resolve(false),
    });
    const recovered = await readPromotionState(store, "pmc");
    expect(recovered.lock).toBeNull();
  });
});
