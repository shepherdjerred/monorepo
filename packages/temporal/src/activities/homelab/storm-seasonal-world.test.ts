import { describe, expect, test, vi } from "vitest";
import type { Command } from "./mining-reset-kubectl.ts";
import { reconcileStormSeasonalWorldWithCommand } from "./storm-seasonal-world.ts";

function stubKubectl(statefulSetJson: string, rconOutput: string) {
  return vi.fn<Command>(async (argv) => ({
    stdout: argv[3] === "get" ? statefulSetJson : rconOutput,
    stderr: "",
    exitCode: 0,
  }));
}

describe("reconcileStormSeasonalWorldWithCommand", () => {
  test("returns SLEEPING when statefulset has zero desired or ready replicas", async () => {
    for (const status of [
      { spec: { replicas: 0 }, status: { readyReplicas: 0 } },
      { spec: { replicas: 1 }, status: { readyReplicas: 0 } },
    ]) {
      const run = stubKubectl(JSON.stringify(status), "");
      expect(await reconcileStormSeasonalWorldWithCommand(run)).toBe(
        "SLEEPING",
      );
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]?.[0]).toEqual([
        "--request-timeout=15s",
        "-n",
        "minecraft-tsmc",
        "get",
        "statefulset",
        "minecraft-tsmc",
        "-o",
        "json",
      ]);
    }
  });

  test("parses every valid SEASONAL_WORLD receipt from rcon-cli", async () => {
    const readyJson = JSON.stringify({
      spec: { replicas: 1 },
      status: { readyReplicas: 1 },
    });
    for (const receipt of [
      "UNCHANGED",
      "PLACED",
      "RESTORED",
      "DEFERRED",
      "DRIFT",
      "PAUSED",
    ] as const) {
      const run = stubKubectl(
        readyJson,
        `SEASONAL_WORLD ${receipt}\n${String.fromCodePoint(0x1b)}[0m\n`,
      );
      expect(await reconcileStormSeasonalWorldWithCommand(run)).toBe(receipt);
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[1]?.[0]).toContain("seasonal reconcile-world");
    }
  });

  test("throws on unexpected or malformed RCON responses with a bounded sanitized excerpt", async () => {
    const readyJson = JSON.stringify({
      spec: { replicas: 1 },
      status: { readyReplicas: 1 },
    });
    for (const bad of [
      "SEASONAL_WORLD READY",
      "SEASONAL_WORLD RESTORED extra",
      "Unknown command",
    ]) {
      await expect(
        reconcileStormSeasonalWorldWithCommand(stubKubectl(readyJson, bad)),
      ).rejects.toThrow();
    }

    await expect(
      reconcileStormSeasonalWorldWithCommand(
        stubKubectl(
          readyJson,
          `  Unknown\n\tcommand\r\n${String.fromCodePoint(0x1b)}[31mfor seasonal${String.fromCodePoint(0x1b)}[0m  `,
        ),
      ),
    ).rejects.toThrow(
      "The Storm returned a mismatched seasonal world reconciliation response: Unknown command for seasonal",
    );

    await expect(
      reconcileStormSeasonalWorldWithCommand(stubKubectl(readyJson, "   \n\t")),
    ).rejects.toThrow(
      "The Storm returned a mismatched seasonal world reconciliation response: (empty)",
    );

    const longResponse = `ERR ${"x".repeat(300)}`;
    const err = await reconcileStormSeasonalWorldWithCommand(
      stubKubectl(readyJson, longResponse),
    ).catch((error: unknown) => error);
    expect(err).toBeInstanceOf(Error);
    const message = err instanceof Error ? err.message : "";
    const excerpt = message.replace(
      "The Storm returned a mismatched seasonal world reconciliation response: ",
      "",
    );
    expect(excerpt.length).toBe(200);
    expect(excerpt.endsWith("...")).toBe(true);
  });
});
