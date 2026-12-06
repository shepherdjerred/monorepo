import { ServiceError } from "@temporalio/client";
import { describe, expect, test, vi } from "vitest";
import {
  STARTUP_RETRY_ESCALATION_ATTEMPT,
  type RetrySleep,
} from "#shared/startup-retry.ts";
import { reconcileSchedulesWhenReady } from "./retry-schedule-startup.ts";

function grpcServiceError(code: number, details: string): ServiceError {
  return new ServiceError("Schedule reconciliation RPC failed", {
    cause: Object.assign(new Error(details), {
      code,
      details,
      metadata: { get: () => [] },
    }),
  });
}

describe("reconcileSchedulesWhenReady", () => {
  test.each([
    [14, "Not enough hosts to serve the request"],
    [4, "Deadline exceeded"],
  ])(
    "retries transient gRPC %i until reconciliation succeeds",
    async (code, details) => {
      let calls = 0;
      const delays: number[] = [];
      const escalate = vi.fn<(message: string) => void>();

      await reconcileSchedulesWhenReady({
        namespace: "prod",
        reconcile: async () => {
          calls += 1;
          if (calls <= 2) {
            throw grpcServiceError(code, details);
          }
        },
        random: () => 0,
        sleep: async (delayMs) => {
          delays.push(delayMs);
        },
        escalate,
      });

      expect(calls).toBe(3);
      expect(delays).toEqual([5000, 10_000]);
      expect(escalate).not.toHaveBeenCalled();
    },
  );

  test("escalates once during a prolonged outage and keeps retrying", async () => {
    const failures = STARTUP_RETRY_ESCALATION_ATTEMPT + 1;
    let calls = 0;
    const delays: number[] = [];
    const escalations: string[] = [];

    await reconcileSchedulesWhenReady({
      namespace: "beta",
      reconcile: async () => {
        calls += 1;
        if (calls <= failures) {
          throw grpcServiceError(14, "Unavailable");
        }
      },
      random: () => 0,
      sleep: async (delayMs) => {
        delays.push(delayMs);
      },
      escalate: (message) => {
        escalations.push(message);
      },
    });

    expect(calls).toBe(failures + 1);
    expect(delays).toHaveLength(failures);
    expect(escalations).toHaveLength(1);
    expect(escalations[0]).toContain(
      `Temporal schedule reconciliation for namespace beta has failed ${String(STARTUP_RETRY_ESCALATION_ATTEMPT)} consecutive times`,
    );
  });

  test("fails immediately without retrying on non-transient gRPC 7 PERMISSION_DENIED", async () => {
    const denied = grpcServiceError(7, "Permission denied");
    const reconcile = vi.fn<() => Promise<void>>().mockRejectedValue(denied);
    const sleep = vi.fn<RetrySleep>().mockResolvedValue(undefined);
    const escalate = vi.fn<(message: string) => void>();

    await expect(
      reconcileSchedulesWhenReady({
        namespace: "prod",
        reconcile,
        sleep,
        escalate,
      }),
    ).rejects.toBe(denied);

    expect(reconcile).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    expect(escalate).not.toHaveBeenCalled();
  });
});
