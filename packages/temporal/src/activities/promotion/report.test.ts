import { MockActivityEnvironment } from "@temporalio/testing";
import { describe, expect, it } from "vitest";
import { initialPromotionState } from "#shared/promotion/model.ts";
import { promotionManifest } from "./manifest.ts";
import { ReportEnvelopeV1Schema } from "#shared/reports/report.ts";
import {
  includeRedditOutreachReport,
  promotionAlertFingerprint,
  promotionAlertStates,
  promotionReport,
} from "./report.ts";

function parseReportEnvelope(value: unknown) {
  return ReportEnvelopeV1Schema.parse(value);
}

const attempt = (id: string, status: "unconfirmed" | "uncertain") => ({
  occurrenceId: id,
  attemptedAt: "2026-12-01T19:00:00Z",
  settledAt: null,
  status,
  contentHash: "fixture",
  beforeSubmission: [],
  receiptUrl: null,
  evidenceKey: null,
});

const discordIds = promotionManifest.targets
  .filter((target) => target.hosts.includes("discord.com"))
  .map((target) => target.id);

function signInOutage(reason: "session-expired" | "captcha") {
  return discordIds.map((id) => ({
    ...initialPromotionState(id, 900),
    executionHealth: {
      consecutiveFailures: 1,
      lastOccurrenceId: `failed-${id}`,
      signInReason: reason,
    },
  }));
}

describe("promotion operator reports", () => {
  it("raises one sign-in alert for every Discord target", async () => {
    const states = [
      ...signInOutage("session-expired"),
      initialPromotionState("pmc", 900),
    ];
    const [first] = states;
    if (first === undefined) throw new Error("Discord targets missing");
    expect(discordIds.length).toBeGreaterThan(1);
    expect(
      new Set(
        states
          .slice(0, -1)
          .map((state) => promotionAlertFingerprint(state, states)),
      ).size,
    ).toBe(1);
    const report = parseReportEnvelope(
      await new MockActivityEnvironment().run(() =>
        Promise.resolve(
          promotionReport(promotionAlertStates(first, states), 0, "shared"),
        ),
      ),
    );
    expect(report.checks.map((check) => check.id)).toEqual(discordIds);
    expect(report.actions).toHaveLength(1);
    expect(report.actions[0]).toContain("Jerred: sign in");
  });
  it("alerts again for a new reason or a new outage", () => {
    const fingerprint = (states: ReturnType<typeof signInOutage>) => {
      const [first] = states;
      if (first === undefined) throw new Error("Discord targets missing");
      return promotionAlertFingerprint(first, states);
    };
    const expired = signInOutage("session-expired");
    const recovered = expired.map((state, index) =>
      index === 1
        ? {
            ...state,
            attempts: [
              { ...attempt("later", "uncertain"), status: "verified" as const },
            ],
          }
        : state,
    );
    expect(fingerprint(signInOutage("captcha"))).not.toBe(fingerprint(expired));
    expect(fingerprint(recovered)).not.toBe(fingerprint(expired));
  });
  it("keeps reviewed budget allocations distinct from recorded charges and unknown exact usage", async () => {
    const environment = new MockActivityEnvironment();
    const result = await environment.run(() =>
      Promise.resolve(
        promotionReport([initialPromotionState("pmc", 900)], 0, undefined, {
          aiUsd: 0,
          allocatedAiUsd: 0.04877852,
          unknownAi: 1,
          unallocatedUnknownAi: 0,
        }),
      ),
    );
    const report = parseReportEnvelope(result);
    expect(report.headline).toContain(
      "$0.00000 recorded + $0.04878 reviewed budget allocation",
    );
    expect(report.headline).toContain("1 exact costs unknown (0 unallocated)");
  });
  it("reports uninspected targets as inconclusive instead of successfully verified", async () => {
    const environment = new MockActivityEnvironment();
    const result = await environment.run(() =>
      Promise.resolve(
        promotionReport([initialPromotionState("pmc", 900)], 10_000),
      ),
    );
    const report = parseReportEnvelope(result);
    expect(report.execution).toBe("partial");
    expect(report.verdict).toBe("inconclusive");
    expect(report.checks[0]?.status).toBe("skipped");
    expect(report.checks[0]?.required).toBe(true);
  });
  it.each([
    { stopReason: "logged-out", needsRestoration: true },
    { stopReason: "challenge", needsRestoration: true },
    { stopReason: "rate-limit", needsRestoration: false },
  ])(
    "reports Reddit $stopReason when the day has no new failures",
    async ({ stopReason, needsRestoration }) => {
      const environment = new MockActivityEnvironment();
      const checkedAt = "2026-11-21T05:00:00Z";
      const state = { ...initialPromotionState("pmc", 900), checkedAt };
      const result = await environment.run(() =>
        Promise.resolve(
          includeRedditOutreachReport(
            promotionReport([state], 0),
            "2026-11-20",
            [
              {
                occurrenceId: "fixture",
                completedAt: checkedAt,
                preview: false,
                inspected: 0,
                assessed: 0,
                cached: 0,
                stopReason,
                failures: [],
                replies: [],
                drafts: [],
              },
            ],
          ),
        ),
      );
      const report = parseReportEnvelope(result);
      expect(report.verdict).toBe(needsRestoration ? "attention" : "clear");
      const check = report.checks.find((item) => item.id === "reddit-outreach");
      expect(check?.status).toBe(needsRestoration ? "failed" : "passed");
      const evidence =
        report.evidence.find((item) => item.id === "reddit-outreach")
          ?.excerpt ?? "";
      expect(JSON.parse(evidence)).toMatchObject({
        accountHolds: needsRestoration ? [stopReason] : [],
        blockers: [],
      });
      expect(
        check?.summary.includes(
          `Reddit account requires operator restoration (${stopReason}).`,
        ),
      ).toBe(needsRestoration);
    },
  );
  it("alerts when two actions in a row could not be confirmed", () => {
    const state = initialPromotionState("pmc", 900);
    const one = [attempt("a", "unconfirmed"), attempt("b", "uncertain")];
    expect(promotionAlertFingerprint({ ...state, attempts: one })).toBeNull();
    const two = [attempt("a", "unconfirmed"), attempt("b", "unconfirmed")];
    const alert = promotionAlertFingerprint({ ...state, attempts: two });
    expect(alert).not.toBeNull();
    expect(
      promotionAlertFingerprint({
        ...state,
        attempts: [...two, attempt("c", "uncertain")],
      }),
    ).toBe(alert);
  });
  it("alerts once for a sustained outage, however each failure is worded", () => {
    const once = {
      ...initialPromotionState("pmc", 900),
      blockedReason: "Login required",
      executionHealth: {
        consecutiveFailures: 1,
        lastOccurrenceId: "first",
        failedDays: ["2026-12-01"],
        lastFailureAt: "2026-12-01T19:00:00Z",
      },
    };
    expect(promotionAlertFingerprint(once)).toBeNull();
    const sustained = {
      ...once,
      executionHealth: {
        ...once.executionHealth,
        consecutiveFailures: 3,
        failedDays: ["2026-12-01", "2026-12-02", "2026-12-03"],
      },
    };
    expect(promotionAlertFingerprint(sustained)).not.toBeNull();
    expect(
      promotionAlertFingerprint({
        ...sustained,
        lastOccurrenceId: "second",
        blockedReason: "The login form rejected the request",
      }),
    ).toBe(promotionAlertFingerprint(sustained));
  });
});

describe("promotion disabled targets handling", () => {
  it("excludes disabled destinations from uninspected and marks them required: false so healthy runs report complete", async () => {
    const environment = new MockActivityEnvironment();
    const checkedAt = "2026-11-21T05:00:00Z";
    const enabledChecked = { ...initialPromotionState("pmc", 900), checkedAt };
    const disabledUninspected = initialPromotionState("topg", 900);
    const result = await environment.run(() =>
      Promise.resolve(
        promotionReport([enabledChecked, disabledUninspected], 10_000, {
          enabledTargets: ["pmc"],
        }),
      ),
    );
    const report = parseReportEnvelope(result);
    expect(report.execution).toBe("complete");
    expect(report.verdict).toBe("clear");
    expect(report.checks).toEqual([
      expect.objectContaining({ id: "pmc", required: true, status: "passed" }),
      expect.objectContaining({
        id: "topg",
        required: false,
        status: "skipped",
      }),
    ]);
    expect(report.checks[1]?.summary).toContain("Disabled.");

    const enabledUninspected = await environment.run(() =>
      Promise.resolve(
        promotionReport(
          [initialPromotionState("pmc", 900), disabledUninspected],
          10_000,
          { enabledTargets: ["pmc"] },
        ),
      ),
    );
    const partialReport = parseReportEnvelope(enabledUninspected);
    expect(partialReport.execution).toBe("partial");
    expect(partialReport.verdict).toBe("inconclusive");
    expect(partialReport.checks[0]?.required).toBe(true);
    expect(partialReport.checks[1]?.required).toBe(false);
  });
});
