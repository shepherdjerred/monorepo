import { describe, expect, test } from "vitest";
import { ActivityCancellationType } from "@temporalio/workflow";
import {
  NOTIFICATION_DELIVERY_HEARTBEAT_TIMEOUT_MS,
  NOTIFICATION_DELIVERY_START_TO_CLOSE_MS,
  NOTIFICATION_PRE_SEND_BUDGET_MS,
} from "#src/activity-contracts.ts";
import {
  SCHEDULED_REPORT_ATTEMPT_WINDOW_MS,
  SCHEDULED_REPORT_RUN_TIMEOUT_MS,
  SCHEDULED_REPORT_START_TIMEOUT_MS,
  SCHEDULED_REPORT_WORKFLOW_TIMEOUT_MS,
  type ScoutStage,
} from "#src/contracts.ts";
import { SCOUT_PIPELINE_ACTIVITY_QUEUE_CLASSES } from "#src/identifiers.ts";
import {
  BACKGROUND_ACTIVITY_OPTIONS,
  BACKGROUND_ACTIVITY_RETRY_POLICY,
  LAKE_ACTIVITY_OPTIONS,
  NOTIFICATION_DELIVERY_ACTIVITY_OPTIONS,
  REALTIME_ACTIVITY_OPTIONS,
  SCHEDULED_REPORT_ACTIVITY_OPTIONS,
  backgroundPipelineActivities,
  lakePipelineActivities,
  notificationDeliveryActivities,
  realtimePipelineActivities,
  scheduledReportActivities,
} from "./activity-options.ts";

describe("background activity retry ownership", () => {
  test("keeps four attempts for transient failures and stops quota retries", () => {
    expect(BACKGROUND_ACTIVITY_RETRY_POLICY.maximumAttempts).toBe(4);
    expect(BACKGROUND_ACTIVITY_RETRY_POLICY.nonRetryableErrorTypes).toContain(
      "ProviderQuotaExhausted",
    );
  });
});

describe("scheduled report attempt window", () => {
  test("keeps a scheduled report queued for a day", () => {
    expect(SCHEDULED_REPORT_ACTIVITY_OPTIONS.scheduleToCloseTimeout).toBe(
      SCHEDULED_REPORT_ATTEMPT_WINDOW_MS,
    );
    expect(SCHEDULED_REPORT_ACTIVITY_OPTIONS.scheduleToStartTimeout).toBe(
      SCHEDULED_REPORT_START_TIMEOUT_MS,
    );
    expect(SCHEDULED_REPORT_ACTIVITY_OPTIONS.startToCloseTimeout).toBe(
      SCHEDULED_REPORT_RUN_TIMEOUT_MS,
    );
    expect(SCHEDULED_REPORT_WORKFLOW_TIMEOUT_MS).toBeGreaterThan(
      SCHEDULED_REPORT_ATTEMPT_WINDOW_MS,
    );
    expect(BACKGROUND_ACTIVITY_OPTIONS.scheduleToCloseTimeout).toBe("2 hours");
    expect(SCHEDULED_REPORT_ACTIVITY_OPTIONS.retry).toBe(
      BACKGROUND_ACTIVITY_RETRY_POLICY,
    );
    expect(() => scheduledReportActivities("prod")).not.toThrow();
  });
});

const STAGES: readonly ScoutStage[] = ["dev", "beta", "prod"];

describe("V2 proxy factories", () => {
  test("build options the SDK accepts, for every stage", () => {
    // `proxyActivities` validates eagerly: an options set with neither a
    // start-to-close nor a schedule-to-close timeout throws here rather than
    // at the first Activity a live Workflow tries to schedule.
    for (const stage of STAGES) {
      expect(() => realtimePipelineActivities(stage)).not.toThrow();
      expect(() => backgroundPipelineActivities(stage)).not.toThrow();
      expect(() => lakePipelineActivities(stage)).not.toThrow();
      expect(() => notificationDeliveryActivities(stage)).not.toThrow();
    }
  });

  test("expose the V2 activity surface, not v1's", () => {
    expect(
      typeof realtimePipelineActivities("prod").commitMatchObservation,
    ).toBe("function");
    expect(
      typeof backgroundPipelineActivities("prod")
        .scanPipelineReconciliationPage,
    ).toBe("function");
    expect(typeof lakePipelineActivities("prod").stageLakeProjection).toBe(
      "function",
    );
    expect(
      typeof notificationDeliveryActivities("prod").deliverNotification,
    ).toBe("function");
  });

  test("cover every queue class a V2 activity declares", () => {
    // A V2 Activity assigned to a class with no factory would have nothing to
    // dispatch it, and `interactive` in particular must stay uncovered: that
    // queue serves a human waiting on a turn.
    const factoriesByQueueClass = {
      realtime: realtimePipelineActivities,
      background: backgroundPipelineActivities,
      lake: lakePipelineActivities,
    };
    for (const queueClass of new Set(
      Object.values(SCOUT_PIPELINE_ACTIVITY_QUEUE_CLASSES),
    )) {
      expect(factoriesByQueueClass).toHaveProperty(queueClass);
    }
  });
});

describe("frozen V2 activity budgets", () => {
  test("never retries a notification send", () => {
    // The request may have posted to Discord before the response was lost, so
    // a second attempt can double-deliver to a user. One attempt makes an
    // ambiguous send terminate, which the Workflow records as
    // `unknown-delivery` against that attempt's nonce.
    expect(NOTIFICATION_DELIVERY_ACTIVITY_OPTIONS.retry.maximumAttempts).toBe(
      1,
    );
  });

  test("waits out a cancelled send rather than abandoning its outcome", () => {
    expect(NOTIFICATION_DELIVERY_ACTIVITY_OPTIONS.cancellationType).toBe(
      ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    );
  });

  test("gives delivery Discord's budget, not the shared realtime one", () => {
    // A send that has not answered in 30 seconds is already ambiguous;
    // waiting out the realtime window only widens the window in which the
    // Workflow cannot say what happened.
    expect(NOTIFICATION_DELIVERY_ACTIVITY_OPTIONS.startToCloseTimeout).toBe(
      NOTIFICATION_DELIVERY_START_TO_CLOSE_MS,
    );
    expect(NOTIFICATION_DELIVERY_ACTIVITY_OPTIONS.scheduleToCloseTimeout).toBe(
      "2 minutes",
    );
    expect(
      NOTIFICATION_DELIVERY_ACTIVITY_OPTIONS.scheduleToCloseTimeout,
    ).not.toBe(REALTIME_ACTIVITY_OPTIONS.scheduleToCloseTimeout);
  });

  test("leaves the Activity room to answer its own pre-send failures", () => {
    // The budget is what keeps a slow receipt read, object fetch or guild
    // lookup from being decided by the server's clock instead of by the
    // Activity — a timeout there is indistinguishable from an unanswered
    // Discord request, and this lane never retries one of those.
    expect(NOTIFICATION_PRE_SEND_BUDGET_MS).toBeLessThan(
      NOTIFICATION_DELIVERY_HEARTBEAT_TIMEOUT_MS,
    );
    expect(NOTIFICATION_PRE_SEND_BUDGET_MS).toBeLessThan(
      NOTIFICATION_DELIVERY_START_TO_CLOSE_MS,
    );
    expect(NOTIFICATION_DELIVERY_ACTIVITY_OPTIONS.heartbeatTimeout).toBe(
      NOTIFICATION_DELIVERY_HEARTBEAT_TIMEOUT_MS,
    );
  });

  test("heartbeats lake staging through long projections", () => {
    expect(LAKE_ACTIVITY_OPTIONS.heartbeatTimeout).toBe("30 seconds");
    expect(LAKE_ACTIVITY_OPTIONS.startToCloseTimeout).toBe("2 hours");
    expect(LAKE_ACTIVITY_OPTIONS.scheduleToCloseTimeout).toBe("6 hours");
  });

  test("spends the same budget on V2 background work as on detached v1 work", () => {
    // Identity, not equality: one object, so the two cannot drift apart.
    expect(BACKGROUND_ACTIVITY_OPTIONS.retry).toBe(
      BACKGROUND_ACTIVITY_RETRY_POLICY,
    );
  });

  test("keeps realtime latency-shaped for both pipelines", () => {
    expect(REALTIME_ACTIVITY_OPTIONS.startToCloseTimeout).toBe("90 seconds");
    expect(REALTIME_ACTIVITY_OPTIONS.retry.maximumAttempts).toBe(5);
  });
});
