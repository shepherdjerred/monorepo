import { METRIC_IDS } from "@shepherdjerred/ops-model/metric-ids.ts";
import { expect, test, vi } from "vitest";
import {
  collectExperiments,
  EXPERIMENTS_COLLECTOR_TIMEOUT_MS,
  mapExperimentsReviewSummary,
} from "./collector.ts";

const ID_1 = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";

test("links one aggregate review signal to the native Hub queue", async () => {
  const result = await collectExperiments(
    "http://experiments:7408",
    (input) => {
      expect(String(input)).toBe(
        "http://experiments:7408/internal/v1/review-summary",
      );
      return Promise.resolve(Response.json({ dueCount: 3 }));
    },
  );
  expect(result.signals).toEqual([
    expect.objectContaining({
      needsMe: true,
      severity: "info",
      title: "3 experiments due for review",
      attributes: { dueCount: 3 },
      links: [
        expect.objectContaining({
          url: expect.stringMatching(/\/experiments\?view=due$/u),
        }),
      ],
    }),
  ]);
  expect(result.metrics).toEqual([
    expect.objectContaining({ id: METRIC_IDS.experimentsDue, value: 3 }),
  ]);
});

test("enriches signal detail, attributes, links, severity, and metrics from full review summary", async () => {
  const result = await collectExperiments("http://experiments:7408", () =>
    Promise.resolve(
      Response.json({
        dueCount: 26,
        runningCount: 40,
        missingEvidenceCount: 19,
        dueMissingEvidenceCount: 12,
        dueExperiments: [
          {
            id: ID_1,
            identifier: "EXP-12",
            title: "Cache warmup",
            owner: "claude:session-1",
            reviewDate: "2026-12-29",
            evidenceCount: 0,
            lastEvidenceAt: null,
            overdueDays: 1,
          },
          {
            id: ID_2,
            identifier: "EXP-15",
            title: "Worker concurrency",
            owner: "jerred",
            reviewDate: "2026-12-30",
            evidenceCount: 2,
            lastEvidenceAt: "2026-12-29T10:00:00Z",
            overdueDays: 0,
          },
        ],
        dueTruncated: true,
      }),
    ),
  );

  expect(result.signals).toHaveLength(1);
  const [signal] = result.signals;
  expect(signal).toMatchObject({
    id: "experiments:due-for-review",
    severity: "warning",
    needsMe: true,
    title: "26 experiments due for review",
    attributes: {
      dueCount: 26,
      runningCount: 40,
      missingEvidenceCount: 19,
      dueMissingEvidenceCount: 12,
      dueTruncated: true,
      dueIds: "EXP-12, EXP-15",
      dueOwners: "claude:session-1, jerred",
    },
  });
  expect(signal?.detail).toContain("Running: 40");
  expect(signal?.detail).toContain("Missing evidence: 19 (12 due)");
  expect(signal?.detail).toContain("EXP-12 Cache warmup");
  expect(signal?.detail).toContain("0 evidence");
  expect(signal?.detail).toContain("1d overdue");
  expect(signal?.detail).toContain("+24 more");
  expect(signal?.links).toHaveLength(3);
  expect(signal?.links?.[1]?.url).toMatch(/\/experiments\/EXP-12$/u);

  expect(result.metrics).toEqual([
    expect.objectContaining({ id: METRIC_IDS.experimentsDue, value: 26 }),
    expect.objectContaining({ id: METRIC_IDS.experimentsRunning, value: 40 }),
    expect.objectContaining({
      id: METRIC_IDS.experimentsMissingEvidence,
      value: 19,
      severity: "warning",
    }),
  ]);
});

test("surfaces informational missing-evidence signal when no experiments are due yet", () => {
  const result = mapExperimentsReviewSummary({
    dueCount: 0,
    runningCount: 5,
    missingEvidenceCount: 3,
    dueMissingEvidenceCount: 0,
    dueExperiments: [],
    dueTruncated: false,
  });
  expect(result.signals).toEqual([
    expect.objectContaining({
      id: "experiments:missing-evidence",
      kind: "experiments-missing-evidence",
      severity: "info",
      needsMe: false,
      title: "3 running experiments have no recorded evidence",
      attributes: { runningCount: 5, missingEvidenceCount: 3 },
    }),
  ]);
});

test("an empty queue produces no attention signal", async () => {
  const result = await collectExperiments("http://experiments:7408", () =>
    Promise.resolve(Response.json({ dueCount: 0 })),
  );
  expect(result.signals).toEqual([]);
});

test("an unavailable or invalid source fails collection", async () => {
  await expect(
    collectExperiments("http://experiments:7408", () =>
      Promise.resolve(new Response(null, { status: 503 })),
    ),
  ).rejects.toThrow("503");
  await expect(
    collectExperiments("http://experiments:7408", () =>
      Promise.resolve(Response.json({ dueCount: -1 })),
    ),
  ).rejects.toThrow();
});

test("uses the 15s collector timeout budget and disables redirects", async () => {
  const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
  try {
    let receivedInit: RequestInit | undefined;
    await collectExperiments("http://experiments:7408", (_input, init) => {
      receivedInit = init;
      return Promise.resolve(Response.json({ dueCount: 0 }));
    });
    expect(EXPERIMENTS_COLLECTOR_TIMEOUT_MS).toBe(15_000);
    expect(timeoutSpy).toHaveBeenCalledWith(EXPERIMENTS_COLLECTOR_TIMEOUT_MS);
    expect(receivedInit?.redirect).toBe("error");
    expect(receivedInit?.signal).toBeInstanceOf(AbortSignal);
  } finally {
    timeoutSpy.mockRestore();
  }
});
