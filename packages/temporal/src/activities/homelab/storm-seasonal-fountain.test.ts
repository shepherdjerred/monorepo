import { describe, expect, test, vi } from "vitest";
import type { Command } from "./mining-reset-kubectl.ts";
import { reconcileStormFountainWithCommand } from "./storm-seasonal-fountain.ts";

function fixture(replicas: number, readyReplicas: number, response: string) {
  const command = vi.fn<Command>(async (args) => ({
    stdout: args.includes("get")
      ? JSON.stringify({ spec: { replicas }, status: { readyReplicas } })
      : response,
    stderr: "",
    exitCode: 0,
  }));
  return command;
}

describe("The Storm fountain reconciliation activity", () => {
  test.each([
    [0, 0],
    [1, 0],
  ])("skips an unavailable Paper pod (%i/%i)", async (replicas, ready) => {
    const command = fixture(replicas, ready, "");
    await expect(reconcileStormFountainWithCommand(command)).resolves.toBe(
      "SLEEPING",
    );
    expect(command).toHaveBeenCalledExactlyOnceWith(
      [
        "--request-timeout=15s",
        "-n",
        "minecraft-tsmc",
        "get",
        "statefulset",
        "minecraft-tsmc",
        "-o",
        "json",
      ],
      undefined,
    );
  });

  test.each(["UNCHANGED", "PLACED", "RESTORED", "DEFERRED", "DRIFT", "PAUSED"])(
    "returns Paper's %s receipt",
    async (state) => {
      const command = fixture(
        1,
        1,
        `SEASONAL_FOUNTAIN ${state}\r\n${String.fromCodePoint(0x1b)}[0m\n`,
      );
      await expect(reconcileStormFountainWithCommand(command)).resolves.toBe(
        state,
      );
      expect(command).toHaveBeenCalledTimes(2);
      expect(command).toHaveBeenLastCalledWith(
        [
          "--request-timeout=15s",
          "-n",
          "minecraft-tsmc",
          "exec",
          "minecraft-tsmc-0",
          "-c",
          "minecraft-tsmc",
          "--",
          "rcon-cli",
          "seasonal reconcile-fountain",
        ],
        undefined,
      );
    },
  );

  test.each([
    "SEASONAL_FOUNTAIN READY",
    "SEASONAL_FOUNTAIN RESTORED xyz",
    "Unknown command",
  ])("rejects a foreign or unsupported response: %s", async (response) => {
    await expect(
      reconcileStormFountainWithCommand(fixture(1, 1, response)),
    ).rejects.toThrow();
  });
});
