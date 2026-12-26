import { describe, expect, it } from "vitest";
import { requirePausedDeliverySchedules } from "./content-delivery-recovery-schedules.ts";

const schedules = (running: string | null, busy: string | null = null) => ({
  getHandle: (id: string) => ({
    describe: () =>
      Promise.resolve({
        state: { paused: id !== running },
        info: { runningActions: id === busy ? ["open"] : [] },
        action: {
          workflowType:
            id === "delivery-dispatch"
              ? "deliveryDispatchWorkflow"
              : "deliveryHousekeepingWorkflow",
          taskQueue: "delivery-workflows",
        },
      }),
  }),
});

describe("requirePausedDeliverySchedules", () => {
  it("accepts two paused and idle Schedules", async () => {
    await expect(
      requirePausedDeliverySchedules(schedules(null)),
    ).resolves.toBeUndefined();
  });

  it.each(["delivery-dispatch", "delivery-housekeeping"])(
    "refuses while %s is running or still has an open action (INC-258)",
    async (id) => {
      const refusal = `Pause the ${id} Schedule`;
      await expect(
        requirePausedDeliverySchedules(schedules(id)),
      ).rejects.toThrow(refusal);
      await expect(
        requirePausedDeliverySchedules(schedules(null, id)),
      ).rejects.toThrow(refusal);
    },
  );
});
