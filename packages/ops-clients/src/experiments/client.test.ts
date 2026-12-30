import { describe, expect, test, vi } from "vitest";
import {
  EXPERIMENTS_OPS_TIMEOUT_MS,
  fetchExperimentsReviewSummary,
} from "./client.ts";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("fetchExperimentsReviewSummary", () => {
  test("fetches and validates enriched experiments review summary", async () => {
    const summary = await fetchExperimentsReviewSummary(
      "http://experiments:7408",
      (input) => {
        expect(String(input)).toBe(
          "http://experiments:7408/internal/v1/review-summary",
        );
        return Promise.resolve(
          Response.json({
            dueCount: 1,
            runningCount: 4,
            missingEvidenceCount: 2,
            dueMissingEvidenceCount: 1,
            dueExperiments: [
              {
                id: ID,
                identifier: "EXP-7",
                title: "Shrink CI artifacts",
                owner: "claude:session-7",
                reviewDate: "2026-12-29",
                evidenceCount: 0,
                lastEvidenceAt: null,
                overdueDays: 1,
              },
            ],
            dueTruncated: false,
          }),
        );
      },
    );
    expect(summary).toMatchObject({
      dueCount: 1,
      runningCount: 4,
      missingEvidenceCount: 2,
      dueMissingEvidenceCount: 1,
      dueTruncated: false,
    });
    expect(summary.dueExperiments[0]?.identifier).toBe("EXP-7");
  });

  test("enforces 15s timeout, disables redirects, and rejects bad status or schema", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    try {
      let capturedInit: RequestInit | undefined;
      await fetchExperimentsReviewSummary(
        "http://experiments:7408",
        (_input, init) => {
          capturedInit = init;
          return Promise.resolve(Response.json({ dueCount: 0 }));
        },
      );
      expect(timeoutSpy).toHaveBeenCalledWith(EXPERIMENTS_OPS_TIMEOUT_MS);
      expect(capturedInit?.redirect).toBe("error");
      expect(capturedInit?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      timeoutSpy.mockRestore();
    }

    await expect(
      fetchExperimentsReviewSummary("http://experiments:7408", () =>
        Promise.resolve(new Response(null, { status: 503 })),
      ),
    ).rejects.toThrow("503");

    await expect(
      fetchExperimentsReviewSummary("http://experiments:7408", () =>
        Promise.resolve(Response.json({ dueCount: -1 })),
      ),
    ).rejects.toThrow();
  });
});
