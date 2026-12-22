import { describe, expect, it, vi } from "vitest";
import { broadcastStormSeasonalWithCommand } from "./storm-seasonal-broadcast.ts";
import type { Command } from "./mining-reset-kubectl.ts";

const announcement = { eventId: "winter_vigil", kind: "start" } as const;
const replicas = (ready: number) =>
  JSON.stringify({ spec: { replicas: 1 }, status: { readyReplicas: ready } });
const success = (stdout: string) => ({ stdout, stderr: "", exitCode: 0 });

describe("seasonal Minecraft delivery", () => {
  it("skips a sleeping server without executing a console command", async () => {
    const command = vi
      .fn<Command>()
      .mockResolvedValueOnce(success(replicas(0)));
    await expect(
      broadcastStormSeasonalWithCommand(announcement, command),
    ).resolves.toBe("sleeping");
    expect(command).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["SENT", "sent"],
    ["PAUSED", "paused"],
  ])("requires the console receipt %s", async (ack, outcome) => {
    const command = vi
      .fn<Command>()
      .mockResolvedValueOnce(success(replicas(1)))
      .mockResolvedValueOnce(
        success(
          `Seasonal broadcast\nSEASONAL_BROADCAST ${ack} winter_vigil start${String.fromCodePoint(0x1b)}[0m\n`,
        ),
      );
    await expect(
      broadcastStormSeasonalWithCommand(announcement, command),
    ).resolves.toBe(outcome);
    expect(command.mock.calls[1]?.[0].at(-1)).toBe(
      "seasonal broadcast winter_vigil start",
    );
  });

  it("treats a mismatched receipt as an ambiguous result", async () => {
    const command = vi
      .fn<Command>()
      .mockResolvedValueOnce(success(replicas(1)))
      .mockResolvedValueOnce(
        success("SEASONAL_BROADCAST SENT stormnight start"),
      );
    await expect(
      broadcastStormSeasonalWithCommand(announcement, command),
    ).rejects.toThrow("no matching seasonal broadcast acknowledgement");
  });
});
