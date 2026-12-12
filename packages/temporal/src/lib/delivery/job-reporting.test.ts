import { expect, test, vi } from "vitest";
const send = vi.hoisted(() => vi.fn());
vi.mock("@sentry/bun", () => ({ captureEvent: send }));
import { reportFailedDeliveryJob } from "./job-reporting.ts";
import { reportActivityFailure } from "#observability/activity-errors.ts";

test("stage failure events are stable, payload-free and cannot change job outcome", () => {
  const receipt = {
    namespace: "delivery-worker-jobs" as const,
    name: "private-name",
    uid: "99999999-9999-4999-8999-999999999999",
    specFingerprint: "private-fingerprint",
    requestId: "private-request",
  };
  const failure = new Error("private-failure");
  reportFailedDeliveryJob(receipt, "test", failure);
  reportFailedDeliveryJob(receipt, "test", failure);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]?.[0]).toEqual(send.mock.calls[1]?.[0]);
  expect(JSON.stringify(send.mock.calls)).not.toContain("private-");
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    message: "Delivery stage Job failed",
    tags: { component: "delivery-stage-job", recipe: "test" },
  });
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
  expect(send.mock.calls[0]?.[0]).toEqual(send.mock.calls[1]?.[0]);
  send.mockReset();
});
