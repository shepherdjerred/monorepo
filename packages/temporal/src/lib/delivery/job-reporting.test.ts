import { expect, test, vi } from "vitest";
const send = vi.hoisted(() => vi.fn());
vi.mock("@sentry/bun", () => ({ captureException: send }));
import { reportFailedDeliveryJob } from "./job-reporting.ts";
import { reportActivityFailure } from "#observability/activity-errors.ts";

test("stage failure events are stable, name the job and cannot change job outcome", () => {
  const receipt = {
    namespace: "delivery-worker-jobs" as const,
    name: "stage-1",
    uid: "99999999-9999-4999-8999-999999999999",
    specFingerprint: "hash",
    requestId: "request-1",
  };
  const failure = new Error("Delivery Job failed");
  reportFailedDeliveryJob(receipt, "test", failure);
  reportFailedDeliveryJob(receipt, "test", failure);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(send.mock.calls[0]).toMatchObject([
    failure,
    {
      event_id: expect.stringMatching(/^[0-9a-f]{32}$/u),
      captureContext: {
        fingerprint: ["delivery-stage-job", "test"],
        tags: {
          component: "delivery-stage-job",
          recipe: "test",
          job: "stage-1",
          requestId: "request-1",
        },
      },
    },
  ]);
  send.mockImplementation(() => {
    throw new Error("unavailable");
  });
  expect(() => reportFailedDeliveryJob(receipt, "test", failure)).not.toThrow();
  send.mockReset();
});

test("a terminal Job report suppresses the duplicate activity report on any attempt", async () => {
  const receipt = {
    namespace: "delivery-worker-jobs" as const,
    name: "job",
    uid: "99999999-9999-4999-8999-999999999999",
    specFingerprint: "hash",
    requestId: "request",
  };
  const generic = vi.fn();
  const failure = new Error("private");
  for (const attempt of [1, 2]) {
    await expect(
      reportActivityFailure(
        { activityType: "stage", attempt, maximumAttempts: 2 },
        generic,
        async () => {
          reportFailedDeliveryJob(receipt, "test", failure);
          throw failure;
        },
      ),
    ).rejects.toBe(failure);
  }
  expect(generic).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  send.mockReset();
});
