import { afterEach, describe, expect, it, vi } from "vitest";
import type * as SentryType from "@sentry/bun";
import { ApplicationFailure, CancelledFailure } from "@temporalio/activity";
import { reportActivityFailure } from "@shepherdjerred/temporal-observability/activity-errors";

const sentryMocks = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(() => "event-id"),
  flush: vi.fn(async () => true),
}));

vi.mock("@sentry/bun", async (importOriginal) => ({
  ...(await importOriginal<typeof SentryType>()),
  ...sentryMocks,
}));

import { prepareScoutServerError } from "#src/bugsink-filters.ts";
import { RiotHttpError } from "#src/league/api/client/errors.ts";
import {
  initScoutWorkflowWorkerErrors,
  reportScoutActivityError,
  reportScoutWorkflowWorkerFailure,
} from "./error-reporting.ts";

function riotHttpError(status: number): RiotHttpError {
  return new RiotHttpError({
    status,
    statusText: status === 429 ? "Too Many Requests" : "Error",
    body: null,
    url: "https://americas.api.riotgames.com/lol/match/v5/matches/NA1_12345",
    headers: new Headers(),
  });
}

describe("Scout Temporal worker error reporting", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("reports exhausted and non-retryable Activity failures to Sentry with workflow tags", async () => {
    const info = {
      activityType: "runReport",
      attempt: 1,
      maximumAttempts: 3,
      temporalNamespace: "prod",
      workflowType: "scheduledReportWorkflow",
      workflowId: "report-1",
      runId: "run-1",
      taskQueue: "scout-prod-background",
    };

    // Retryable non-final attempt should not report.
    const transient = new Error("transient failure");
    await expect(
      reportActivityFailure(info, reportScoutActivityError, async () => {
        throw transient;
      }),
    ).rejects.toBe(transient);
    expect(sentryMocks.captureException).not.toHaveBeenCalled();

    // Non-retryable failure reports immediately with tags & fingerprint.
    const fatal = ApplicationFailure.nonRetryable(
      "invalid report config",
      "InvalidReportConfig",
    );
    await expect(
      reportActivityFailure(info, reportScoutActivityError, async () => {
        throw fatal;
      }),
    ).rejects.toBe(fatal);

    expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);
    expect(sentryMocks.captureException).toHaveBeenCalledWith(fatal, {
      level: "error",
      tags: expect.objectContaining({
        component: "scout-temporal-activity",
        operation: "runReport",
        activityType: "runReport",
        workflowType: "scheduledReportWorkflow",
        workflowId: "report-1",
        runId: "run-1",
        taskQueue: "scout-prod-background",
        failureType: "InvalidReportConfig",
      }),
      fingerprint: [
        "temporal-activity-failure",
        "runReport",
        "InvalidReportConfig",
        "InvalidReportConfig",
      ],
    });

    // Cancellation is never reported.
    sentryMocks.captureException.mockClear();
    const cancelled = new CancelledFailure("cancelled");
    await expect(
      reportActivityFailure(info, reportScoutActivityError, async () => {
        throw cancelled;
      }),
    ).rejects.toBe(cancelled);
    expect(sentryMocks.captureException).not.toHaveBeenCalled();
  });

  it("attaches active Activity tags and scrubs credentials in prepareScoutServerError", async () => {
    const error = new Error(
      "upstream failed with Bearer super-secret-token-value",
    );
    const prepared = await reportActivityFailure(
      {
        activityType: "importExploreHistory",
        attempt: 1,
        maximumAttempts: 3,
        workflowId: "explore-wf-42",
      },
      vi.fn(),
      async () =>
        prepareScoutServerError(
          {
            type: undefined,
            exception: {
              values: [{ type: "Error", value: error.message }],
            },
          },
          { originalException: error },
        ),
    );

    expect(prepared).toMatchObject({
      tags: expect.objectContaining({
        operation: "importExploreHistory",
        activityType: "importExploreHistory",
        workflowId: "explore-wf-42",
      }),
      exception: {
        values: [
          expect.objectContaining({
            value: expect.stringContaining("upstream failed"),
          }),
        ],
      },
    });
    expect(JSON.stringify(prepared)).not.toContain("super-secret-token-value");
  });

  it("initializes workflow worker Sentry reporting only when DSN is set and flushes fatal errors", async () => {
    expect(initScoutWorkflowWorkerErrors({})).toBe(false);
    expect(sentryMocks.init).not.toHaveBeenCalled();

    expect(
      initScoutWorkflowWorkerErrors(
        {
          ERRORS_DSN: "https://key@logging.sjer.red/1",
          VERSION: "42",
        },
        "prod",
      ),
    ).toBe(true);
    expect(sentryMocks.init).toHaveBeenCalledTimes(1);
    expect(sentryMocks.init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: "https://key@logging.sjer.red/1",
        environment: "prod",
        release: "42",
        enableOpenTelemetrySetup: false,
      }),
    );

    const startupError = new Error("temporal connection refused");
    await reportScoutWorkflowWorkerFailure(startupError, { stage: "prod" });
    expect(sentryMocks.captureException).toHaveBeenCalledWith(startupError, {
      level: "error",
      tags: {
        component: "scout-workflow-worker",
        operation: "workflow-worker.run",
        stage: "prod",
      },
    });
    expect(sentryMocks.flush).toHaveBeenCalledWith(2000);
  });
});

describe("Scout Temporal RiotHttpError 429 suppression", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const singleAttemptInfo = {
    activityType: "crawlTick",
    attempt: 1,
    maximumAttempts: 1,
    temporalNamespace: "prod",
    workflowType: "crawlWorkflow",
    workflowId: "crawl-1",
    runId: "run-1",
    taskQueue: "scout-prod-crawl",
  };

  it("suppresses retryable attempt-1 RiotHttpError 429s even on single-attempt activities", async () => {
    const rateLimited = riotHttpError(429);
    await expect(
      reportActivityFailure(
        singleAttemptInfo,
        reportScoutActivityError,
        async () => {
          throw rateLimited;
        },
      ),
    ).rejects.toBe(rateLimited);
    expect(sentryMocks.captureException).not.toHaveBeenCalled();

    const wrappedRateLimit = new Error("match fetch failed", {
      cause: rateLimited,
    });
    await expect(
      reportActivityFailure(
        singleAttemptInfo,
        reportScoutActivityError,
        async () => {
          throw wrappedRateLimit;
        },
      ),
    ).rejects.toBe(wrappedRateLimit);
    expect(sentryMocks.captureException).not.toHaveBeenCalled();
  });

  it("reports exhausted retry 429s, non-retryable failures, and non-429 RiotHttpErrors", async () => {
    const rateLimited = riotHttpError(429);
    await expect(
      reportActivityFailure(
        {
          ...singleAttemptInfo,
          activityType: "fetchMatch",
          attempt: 3,
          maximumAttempts: 3,
        },
        reportScoutActivityError,
        async () => {
          throw rateLimited;
        },
      ),
    ).rejects.toBe(rateLimited);
    expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);
    expect(sentryMocks.captureException).toHaveBeenCalledWith(
      rateLimited,
      expect.objectContaining({
        level: "error",
        tags: expect.objectContaining({
          component: "scout-temporal-activity",
          activityType: "fetchMatch",
          attempt: 3,
        }),
      }),
    );

    sentryMocks.captureException.mockClear();
    const nonRetryable = ApplicationFailure.nonRetryable(
      "quota exhausted",
      "ProviderQuotaExhausted",
      undefined,
      rateLimited,
    );
    await expect(
      reportActivityFailure(
        singleAttemptInfo,
        reportScoutActivityError,
        async () => {
          throw nonRetryable;
        },
      ),
    ).rejects.toBe(nonRetryable);
    expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);

    sentryMocks.captureException.mockClear();
    const serverError = riotHttpError(500);
    await expect(
      reportActivityFailure(
        singleAttemptInfo,
        reportScoutActivityError,
        async () => {
          throw serverError;
        },
      ),
    ).rejects.toBe(serverError);
    expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);
  });

  it("drops attempt-1 RiotHttpError 429 in prepareScoutServerError while keeping later attempts and non-activity captures", async () => {
    const rateLimited = riotHttpError(429);
    const makeEvent = () => ({
      type: undefined,
      exception: {
        values: [{ type: "RiotHttpError", value: rateLimited.message }],
      },
    });

    const attemptOne = await reportActivityFailure(
      {
        activityType: "fetchMatch",
        attempt: 1,
        maximumAttempts: 4,
        workflowId: "match-wf-1",
      },
      vi.fn(),
      async () =>
        prepareScoutServerError(makeEvent(), {
          originalException: rateLimited,
        }),
    );
    expect(attemptOne).toBeNull();

    const attemptFour = await reportActivityFailure(
      {
        activityType: "fetchMatch",
        attempt: 4,
        maximumAttempts: 4,
        workflowId: "match-wf-1",
      },
      vi.fn(),
      async () =>
        prepareScoutServerError(makeEvent(), {
          originalException: rateLimited,
        }),
    );
    expect(attemptFour).not.toBeNull();

    const outsideActivity = prepareScoutServerError(makeEvent(), {
      originalException: rateLimited,
    });
    expect(outsideActivity).not.toBeNull();
  });
});
