import { describe, expect, test } from "vitest";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { FlagExceptionItem } from "@shepherdjerred/flags/client/management-api.ts";
import {
  EXCEPTION_STATUS_LABEL,
  actionableCount,
  exceptionSearchText,
  exceptionSeverity,
  filterReviewItems,
  httpUrlOrUndefined,
  hubExperimentUrl,
  isActionableException,
  isOverdueException,
  matchesDeploymentStatusFilter,
  parseDeploymentStatusFilter,
  parseReviewStatusFilter,
  reviewCounts,
  reviewDeployments,
  trackerIssueUrl,
  utcToday,
} from "./review-model.ts";

const TODAY = "2026-12-22";

function makeItem(
  overrides: Partial<FlagExceptionItem> & {
    readonly key: string;
    readonly exception: FlagExceptionItem["exception"];
  },
): FlagExceptionItem {
  return {
    deployment: "scout/prod",
    catalog: "scout",
    stage: "prod",
    purpose: `Purpose for ${overrides.key}`,
    owner: "scout",
    liveState: "off",
    betaState: "on",
    ...overrides,
  };
}

const ITEMS: readonly FlagExceptionItem[] = [
  makeItem({
    key: "ops_console",
    deployment: "scout/prod",
    liveState: "targeted",
    betaState: "targeted",
    exception: {
      status: "product_review",
      reason: "Awaiting owner review",
      enableWhen: "Owner signs off",
      whereToTest: "https://beta.scout-for-lol.com",
      issue: "AI-442",
      reviewBy: "2026-12-07",
    },
  }),
  makeItem({
    key: "media_discord",
    deployment: "media/prod",
    catalog: "media",
    owner: "media",
    betaState: null,
    exception: {
      status: "implementing",
      reason: "Discord app not provisioned",
      enableWhen: "Provision credentials",
      issue: "AI-300",
      reviewBy: "2026-12-07",
    },
  }),
  makeItem({
    key: "merge_train",
    deployment: "delivery/prod",
    catalog: "delivery",
    owner: "delivery",
    betaState: null,
    exception: {
      status: "rollout_gated",
      reason: "Waiting on Phase 1 experiment",
      enableWhen: "Experiment wins",
      issue: "AI-2022",
      reviewBy: "2026-12-20",
      experimentId: "3584a24c-648c-4b69-b892-59583fd2b749",
    },
  }),
  makeItem({
    key: "future_implementing",
    deployment: "media/prod",
    catalog: "media",
    owner: "media",
    betaState: null,
    exception: {
      status: "implementing",
      reason: "In progress",
      enableWhen: "Checks pass",
      issue: "AI-605",
      reviewBy: "2026-12-22",
    },
  }),
  makeItem({
    key: "parked_past_date",
    deployment: "storm/prod",
    catalog: "storm",
    owner: "storm",
    betaState: null,
    exception: {
      status: "parked",
      reason: "Deferred for now",
      enableWhen: "Re-prioritized",
      reviewBy: "2026-12-01",
    },
  }),
  makeItem({
    key: "beta_only_flag",
    deployment: "scout/beta",
    stage: "beta",
    betaState: null,
    exception: {
      status: "beta_only",
      reason: "Beta surface only",
      enableWhen: "Prod rollout approved",
      reviewBy: "2026-12-01",
    },
  }),
  makeItem({
    key: "operator_entitlement",
    deployment: "hub/prod",
    catalog: "hub",
    owner: "hub",
    betaState: null,
    exception: {
      status: "entitlement",
      reason: "Permanent operator gate",
    },
  }),
  makeItem({
    key: "no_consumer_flag",
    deployment: "scout/beta",
    stage: "beta",
    betaState: null,
    exception: {
      status: "no_deployed_consumer",
      reason: "No beta deployment",
      enableWhen: "Consumer deployed",
    },
  }),
];

describe("review-model", () => {
  test("utcToday formats a UTC YYYY-MM-DD date", () => {
    expect(utcToday(new Date("2026-12-22T23:30:00.000Z"))).toBe("2026-12-22");
    expect(utcToday(new Date("2026-12-23T00:05:00.000Z"))).toBe("2026-12-23");
  });

  test("isOverdueException only fires for alerting statuses strictly before today", () => {
    expect(
      isOverdueException(
        { status: "implementing", reason: "x", reviewBy: "2026-12-21" },
        TODAY,
      ),
    ).toBe(true);
    expect(
      isOverdueException(
        { status: "rollout_gated", reason: "x", reviewBy: "2026-12-21" },
        TODAY,
      ),
    ).toBe(true);
    // Due today is not yet overdue.
    expect(
      isOverdueException(
        { status: "implementing", reason: "x", reviewBy: TODAY },
        TODAY,
      ),
    ).toBe(false);
    // Non-alerting statuses do not become overdue even with a past reviewBy.
    for (const status of [
      "product_review",
      "parked",
      "beta_only",
      "entitlement",
      "no_deployed_consumer",
    ] as const) {
      expect(
        isOverdueException(
          { status, reason: "x", reviewBy: "2020-01-01" },
          TODAY,
        ),
      ).toBe(false);
    }
    expect(
      isOverdueException({ status: "implementing", reason: "x" }, TODAY),
    ).toBe(false);
  });

  test("isActionableException and exceptionSeverity reflect product_review and overdue", () => {
    const overdueImpl = {
      status: "implementing" as const,
      reason: "x",
      reviewBy: "2026-12-01",
    };
    const futureImpl = {
      status: "implementing" as const,
      reason: "x",
      reviewBy: "2026-12-30",
    };
    const productReview = {
      status: "product_review" as const,
      reason: "x",
    };
    const parked = {
      status: "parked" as const,
      reason: "x",
      reviewBy: "2026-12-01",
    };

    expect(isActionableException(overdueImpl, TODAY)).toBe(true);
    expect(isActionableException(productReview, TODAY)).toBe(true);
    expect(isActionableException(futureImpl, TODAY)).toBe(false);
    expect(isActionableException(parked, TODAY)).toBe(false);

    expect(exceptionSeverity(overdueImpl, TODAY)).toBe("error");
    expect(exceptionSeverity(futureImpl, TODAY)).toBe("info");
    expect(exceptionSeverity(productReview, TODAY)).toBe("warning");
    expect(exceptionSeverity(parked, TODAY)).toBe("unknown");
  });

  test("external URL helpers build Tracker, Hub, and safe http(s) links", () => {
    expect(trackerIssueUrl("AI-442")).toBe(
      `${APP_HOSTS.tracker}/issues/AI-442`,
    );
    expect(hubExperimentUrl("3584a24c-648c-4b69-b892-59583fd2b749")).toBe(
      `${APP_HOSTS.hub}/experiments/3584a24c-648c-4b69-b892-59583fd2b749`,
    );
    expect(httpUrlOrUndefined("https://beta.scout-for-lol.com/dares")).toBe(
      "https://beta.scout-for-lol.com/dares",
    );
    expect(httpUrlOrUndefined("Scout beta Discord server")).toBeUndefined();
    expect(httpUrlOrUndefined("ftp://example.com/test")).toBeUndefined();
    expect(httpUrlOrUndefined("mailto:ops@example.com")).toBeUndefined();
  });

  test("actionableCount and reviewCounts aggregate all statuses accurately", () => {
    expect(actionableCount(ITEMS, TODAY)).toBe(3);
    expect(reviewCounts(ITEMS, TODAY)).toEqual({
      actionable: 3,
      overdue: 2,
      byStatus: {
        product_review: 1,
        implementing: 2,
        rollout_gated: 1,
        beta_only: 1,
        parked: 1,
        entitlement: 1,
        no_deployed_consumer: 1,
      },
    });
  });

  test("filter parsers validate known values and fall back safely", () => {
    expect(parseReviewStatusFilter(undefined)).toBe("actionable");
    expect(parseReviewStatusFilter("bogus")).toBe("actionable");
    expect(parseReviewStatusFilter("all")).toBe("all");
    expect(parseReviewStatusFilter("parked")).toBe("parked");

    expect(parseDeploymentStatusFilter(undefined)).toBe("all");
    expect(parseDeploymentStatusFilter("bogus")).toBe("all");
    expect(parseDeploymentStatusFilter("with_exception")).toBe(
      "with_exception",
    );
    expect(parseDeploymentStatusFilter("actionable")).toBe("actionable");
    expect(parseDeploymentStatusFilter("product_review")).toBe(
      "product_review",
    );
  });

  test("filterReviewItems filters by status, deployment, search, and orders overdue first", () => {
    // Actionable: earliest overdue first, then later overdue, then product_review.
    expect(
      filterReviewItems(ITEMS, {
        status: "actionable",
        deployment: "all",
        query: "",
        today: TODAY,
      }).map((item) => item.key),
    ).toEqual(["media_discord", "merge_train", "ops_console"]);

    expect(
      filterReviewItems(ITEMS, {
        status: "all",
        deployment: "scout/beta",
        query: "",
        today: TODAY,
      }).map((item) => item.key),
    ).toEqual(["beta_only_flag", "no_consumer_flag"]);

    expect(
      filterReviewItems(ITEMS, {
        status: "all",
        deployment: "all",
        query: "beta.scout-for-lol.com",
        today: TODAY,
      }).map((item) => item.key),
    ).toEqual(["ops_console"]);

    expect(
      filterReviewItems(ITEMS, {
        status: "all",
        deployment: "all",
        query: "AI-2022",
        today: TODAY,
      }).map((item) => item.key),
    ).toEqual(["merge_train"]);

    expect(
      filterReviewItems(ITEMS, {
        status: "entitlement",
        deployment: "all",
        query: "",
        today: TODAY,
      }).map((item) => item.key),
    ).toEqual(["operator_entitlement"]);
  });

  test("deployment helpers match lifecycle filters, search text, and deployment list", () => {
    const overdueImpl = ITEMS[1]?.exception;
    if (overdueImpl === undefined) throw new Error("missing fixture");
    expect(matchesDeploymentStatusFilter(undefined, "all", TODAY)).toBe(true);
    expect(
      matchesDeploymentStatusFilter(undefined, "with_exception", TODAY),
    ).toBe(false);
    expect(
      matchesDeploymentStatusFilter(overdueImpl, "actionable", TODAY),
    ).toBe(true);
    expect(
      matchesDeploymentStatusFilter(overdueImpl, "implementing", TODAY),
    ).toBe(true);
    expect(matchesDeploymentStatusFilter(overdueImpl, "parked", TODAY)).toBe(
      false,
    );
    expect(exceptionSearchText(overdueImpl)).toContain(
      EXCEPTION_STATUS_LABEL.implementing,
    );
    expect(exceptionSearchText(overdueImpl)).toContain("AI-300");
    expect(reviewDeployments(ITEMS)).toEqual([
      "delivery/prod",
      "hub/prod",
      "media/prod",
      "scout/beta",
      "scout/prod",
      "storm/prod",
    ]);
  });
});
