import { ScheduleNotFoundError, ServiceError } from "@temporalio/client";
import { expect, test, vi } from "vitest";
import type { RetrySleep } from "#shared/startup-retry.ts";
import { deleteRetiredSchedules } from "./delete-retired-schedules.ts";

const retiredSchedules = [{ id: "retired-first" }, { id: "retired-next" }];

function scheduleDeleteError(code: number, details: string): ServiceError {
  return new ServiceError("Failed to delete schedule", {
    cause: Object.assign(new Error(details), {
      code,
      details,
      metadata: { get: () => [] },
    }),
  });
}

test.each([
  [14, "Not enough hosts to serve the request"],
  [4, "Deadline exceeded"],
])("retries the same retired schedule after gRPC %i", async (code, details) => {
  const attemptedSchedules: string[] = [];
  const sleep = vi.fn<RetrySleep>().mockResolvedValue(undefined);
  let pendingError = true;
  const client = {
    getHandle: (id: string) => ({
      delete: async () => {
        attemptedSchedules.push(id);
        if (pendingError) {
          pendingError = false;
          throw scheduleDeleteError(code, details);
        }
      },
    }),
  };

  await deleteRetiredSchedules(client, retiredSchedules, "prod", sleep);

  expect(attemptedSchedules).toEqual([
    "retired-first",
    "retired-first",
    "retired-next",
  ]);
  expect(sleep).toHaveBeenCalledOnce();
});

test("continues when the retry finds the schedule already deleted", async () => {
  const firstDelete = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(scheduleDeleteError(14, "Unavailable"))
    .mockRejectedValueOnce(
      new ScheduleNotFoundError("Already deleted", "retired-first"),
    );
  const nextDelete = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const client = {
    getHandle: (id: string) => ({
      delete: id === "retired-first" ? firstDelete : nextDelete,
    }),
  };

  await deleteRetiredSchedules(client, retiredSchedules, "prod", () =>
    Promise.resolve(),
  );

  expect(firstDelete).toHaveBeenCalledTimes(2);
  expect(nextDelete).toHaveBeenCalledOnce();
});

test("fails startup without retrying when deletion is denied", async () => {
  const error = scheduleDeleteError(7, "Permission denied");
  const deleteSchedule = vi.fn<() => Promise<void>>().mockRejectedValue(error);
  const client = { getHandle: vi.fn(() => ({ delete: deleteSchedule })) };
  const sleep = vi.fn<RetrySleep>().mockResolvedValue(undefined);

  await expect(
    deleteRetiredSchedules(client, retiredSchedules, "prod", sleep),
  ).rejects.toBe(error);

  expect(client.getHandle).toHaveBeenCalledExactlyOnceWith("retired-first");
  expect(deleteSchedule).toHaveBeenCalledOnce();
  expect(sleep).not.toHaveBeenCalled();
});
