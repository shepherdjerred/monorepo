import { describe, expect, test, vi } from "vitest";
import { runBoundedClaimBatch } from "./bounded-claim-batch.ts";

describe("runBoundedClaimBatch", () => {
  test("returns 0 for an empty item list without invoking callbacks", async () => {
    const claim = vi.fn(async () => true);
    const process = vi.fn(async () => 1);
    const onError = vi.fn(async () => {
      await Promise.resolve();
    });

    await expect(
      runBoundedClaimBatch({
        items: [],
        concurrency: 4,
        claim,
        process,
        onError,
        failureMessage: "empty batch failed",
      }),
    ).resolves.toBe(0);

    expect(claim).not.toHaveBeenCalled();
    expect(process).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  test("rejects non-positive or non-integer concurrency", async () => {
    for (const concurrency of [0, -2, 1.5, Number.NaN]) {
      await expect(
        runBoundedClaimBatch({
          items: ["a"],
          concurrency,
          claim: async () => true,
          process: async () => 1,
          failureMessage: "invalid concurrency",
        }),
      ).rejects.toBeInstanceOf(RangeError);
    }
  });

  test("enforces chunked bounded concurrency and sums completed counts", async () => {
    let active = 0;
    let peakActive = 0;
    const seenClaims = new Map<string, string>();
    let claimCounter = 0;

    const total = await runBoundedClaimBatch({
      items: ["a", "b", "c", "d", "e"],
      concurrency: 2,
      createClaimId: () => {
        claimCounter += 1;
        return `claim-${String(claimCounter)}`;
      },
      claim: async (item, claimId) => {
        seenClaims.set(item, claimId);
        return true;
      },
      process: async (item, claimId) => {
        expect(seenClaims.get(item)).toBe(claimId);
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return item === "e" ? 2 : 1;
      },
      failureMessage: "should not fail",
    });

    expect(total).toBe(6);
    expect(peakActive).toBe(2);
    expect(seenClaims.size).toBe(5);
  });

  test("skips items whose optimistic claim fails", async () => {
    const processed: string[] = [];
    const onError = vi.fn(async () => {
      await Promise.resolve();
    });

    const total = await runBoundedClaimBatch({
      items: ["claimed-1", "contended", "claimed-2"],
      concurrency: 2,
      claim: async (item) => item !== "contended",
      process: async (item) => {
        processed.push(item);
        return 1;
      },
      onError,
      failureMessage: "should not fail",
    });

    expect(total).toBe(2);
    expect(processed).toEqual(["claimed-1", "claimed-2"]);
    expect(onError).not.toHaveBeenCalled();
  });

  test("isolates failures, runs error checkpoints with matching claimId, and throws AggregateError", async () => {
    const processed: string[] = [];
    const checkpoints: { item: string; claimId: string; message: string }[] =
      [];
    const claimedIds = new Map<string, string>();
    const errOne = new Error("boom-1");
    const errTwo = new Error("boom-2");

    let caught: unknown;
    try {
      await runBoundedClaimBatch({
        items: ["fail-1", "ok-1", "fail-2", "ok-2"],
        concurrency: 2,
        claim: async (item, claimId) => {
          claimedIds.set(item, claimId);
          return true;
        },
        process: async (item) => {
          if (item === "fail-1") throw errOne;
          if (item === "fail-2") throw errTwo;
          processed.push(item);
          return 1;
        },
        onError: async (item, claimId, error) => {
          checkpoints.push({
            item,
            claimId,
            message: error instanceof Error ? error.message : String(error),
          });
        },
        failureMessage: "batch items remain pending",
      });
    } catch (error) {
      caught = error;
    }

    expect(processed).toEqual(["ok-1", "ok-2"]);
    expect(checkpoints).toEqual([
      { item: "fail-1", claimId: claimedIds.get("fail-1"), message: "boom-1" },
      { item: "fail-2", claimId: claimedIds.get("fail-2"), message: "boom-2" },
    ]);
    expect(caught).toBeInstanceOf(AggregateError);
    if (caught instanceof AggregateError) {
      expect(caught.message).toBe("batch items remain pending");
      expect(caught.errors).toEqual([errOne, errTwo]);
    }
  });

  test("handles claim rejection without running process or onError and continues remaining items", async () => {
    const claimError = new Error("db lease failed");
    const processed: string[] = [];
    const onError = vi.fn(async () => {
      await Promise.resolve();
    });

    let caught: unknown;
    try {
      await runBoundedClaimBatch({
        items: ["bad-claim", "good-item"],
        concurrency: 2,
        claim: async (item) => {
          if (item === "bad-claim") throw claimError;
          return true;
        },
        process: async (item) => {
          processed.push(item);
          return 1;
        },
        onError,
        failureMessage: "claim batch failure",
      });
    } catch (error) {
      caught = error;
    }

    expect(processed).toEqual(["good-item"]);
    expect(onError).not.toHaveBeenCalled();
    expect(caught).toBeInstanceOf(AggregateError);
    if (caught instanceof AggregateError) {
      expect(caught.message).toBe("claim batch failure");
      expect(caught.errors).toEqual([claimError]);
    }
  });

  test("aggregates failures cleanly when onError is omitted", async () => {
    const failure = new Error("transient outage");
    await expect(
      runBoundedClaimBatch({
        items: ["a"],
        concurrency: 1,
        claim: async () => true,
        process: async () => {
          throw failure;
        },
        failureMessage: "no checkpoint needed",
      }),
    ).rejects.toThrow("no checkpoint needed");
  });
});
