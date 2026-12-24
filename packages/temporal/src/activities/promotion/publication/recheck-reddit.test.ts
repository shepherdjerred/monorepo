import { expect, it, vi } from "vitest";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import {
  updatePromotionState,
  readPromotionState,
} from "#activities/promotion/store.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import { assertPreviousRedditPostVisible } from "./recheck-reddit.ts";
import type * as PublicReceipt from "./public-receipt.ts";

const capture = vi.hoisted(() => vi.fn());
vi.mock("./public-receipt.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof PublicReceipt>()),
  capturePublicRedditReceipt: capture,
}));
vi.mock("#activities/promotion/access/browser-connection.ts", () => ({
  resolvePromotionBrowserConnection: () => ({
    baseUrl: "http://browser.fixture",
    token: "fixture",
    protocol: "first-party",
  }),
}));

it("holds a later Reddit removal while preserving the original receipt", async () => {
  const store = memoryPromotionStore();
  const target = promotionTarget("reddit-mcservers");
  const occurrenceId = "next-eligible-run";
  const date = new Date("2026-11-28T18:00:00Z").toISOString();
  const receiptUrl = "https://www.reddit.com/r/mcservers/comments/abc/storm/";
  const state = await updatePromotionState(store, target.id, (current) => ({
    ...current,
    lock: { occurrenceId, acquiredAt: date },
    attempts: [
      {
        occurrenceId: "prior-run",
        attemptedAt: date,
        settledAt: date,
        status: "verified",
        receiptUrl,
        evidenceKey: "original-proof.png",
        contentExcerpt: "The Storm SMP\nThe copied body.",
        contentHash: "prior-hash",
        beforeSubmission: [],
      },
    ],
  }));
  capture.mockResolvedValue({
    text: "Sorry, this post was removed by Reddit’s filters.",
    screenshotKey: "late-removal.png",
  });
  await expect(
    assertPreviousRedditPostVisible({
      target,
      state,
      store,
      occurrenceId,
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("later filtered");
  expect(capture).toHaveBeenCalledWith(
    expect.objectContaining({
      baseUrl: "http://browser.fixture",
      protocol: "first-party",
    }),
  );
  expect(capture).toHaveBeenCalledWith(
    expect.objectContaining({
      url: receiptUrl,
      expectedQuote: "The Storm SMP",
    }),
  );
  const latest = await readPromotionState(store, target.id);
  expect(latest.attempts[0]).toMatchObject({
    status: "filtered",
    receiptUrl,
    evidenceKey: "original-proof.png",
    moderation: {
      evidenceKey: "late-removal.png",
    },
  });
});
