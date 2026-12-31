import { beforeEach, describe, expect, test, vi } from "vitest";

import { ClassifiedCommandError } from "#activities/command-failure.ts";
import { renovateAutomationActivities } from "./index.ts";
import { MissingInventoryError } from "./ranking-diagnostics.ts";

const dependencies = vi.hoisted(() => ({
  collect: vi.fn(),
  readRanking: vi.fn(),
  writeRanking: vi.fn(),
  writeScanAttempt: vi.fn(),
}));

vi.mock("./dispatch.ts", () => ({ dispatchRenovateBundle: vi.fn() }));
vi.mock("./ranking.ts", () => ({ rankRenovateUpdates: dependencies.collect }));
vi.mock("./store.ts", () => ({
  createRenovateStore: () => dependencies,
}));

describe("refreshRenovateRanking", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("records a failed attempt and leaves the last usable ranking alone", async () => {
    const failure = new Error("invalid lookup report");
    dependencies.collect.mockRejectedValueOnce(failure);

    await expect(
      renovateAutomationActivities.refreshRenovateRanking(),
    ).rejects.toBe(failure);
    expect(dependencies.writeRanking).not.toHaveBeenCalled();
    expect(dependencies.writeScanAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        reason: "The Renovate scan or snapshot write failed. See Temporal.",
      }),
    );
  });

  test("retains the prior ranking and publishes only the fixed rate-limit reason", async () => {
    const baseSha = "b".repeat(40);
    const failure = new MissingInventoryError({
      baseSha,
      problems: [{ err: { response: { statusCode: 429, body: "sensitive" } } }],
      repositories: [{ packageFiles: {} }],
    });
    dependencies.collect.mockRejectedValueOnce(failure);
    await expect(
      renovateAutomationActivities.refreshRenovateRanking(),
    ).rejects.toBe(failure);
    expect(dependencies.writeRanking).not.toHaveBeenCalled();
    expect(dependencies.writeScanAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        reason:
          "Renovate did not return an inventory for the cloned repository. An upstream service rate-limited the lookup (HTTP 429).",
        baseSha,
        inventoryFailure: {
          kind: "no-package-files",
          repositoryCount: 1,
          packageFileCount: 0,
          problemCount: 1,
          httpStatuses: [429],
        },
      }),
    );
  });

  test("records the fixed reason of a classified command failure", async () => {
    const failure = new ClassifiedCommandError("bun install", 1, "disk-full");
    dependencies.collect.mockRejectedValueOnce(failure);

    await expect(
      renovateAutomationActivities.refreshRenovateRanking(),
    ).rejects.toBe(failure);
    expect(dependencies.writeScanAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        reason:
          "The Renovate scan failed: no space left on device. See Temporal.",
      }),
    );
  });

  test("publishes a usable ranking before marking an attempt successful", async () => {
    const ranking = {
      scannedAt: "2026-11-26T12:00:00.000Z",
      baseSha: "a".repeat(40),
      coverage: "complete",
      warnings: [],
      candidates: [],
    };
    const artifact = { status: "matched" };
    dependencies.collect.mockResolvedValueOnce({ snapshot: ranking, artifact });
    dependencies.writeRanking.mockResolvedValueOnce(ranking);

    await expect(
      renovateAutomationActivities.refreshRenovateRanking(),
    ).resolves.toMatchObject({ total: 0, baseSha: ranking.baseSha });
    expect(dependencies.writeRanking).toHaveBeenCalledWith(ranking, artifact);
    expect(dependencies.writeRanking).toHaveBeenCalledBefore(
      dependencies.writeScanAttempt,
    );
    expect(dependencies.writeScanAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "succeeded",
        baseSha: ranking.baseSha,
      }),
    );
  });

  test("passes the previous ranking into the scan", async () => {
    const bulletin = {
      id: "bulletin",
      name: "XenForo security announcement",
      ecosystem: "manual security review",
      targets: [{ datasource: "custom.xenforo-security" }],
      rationale: "Review the announcement.",
    };
    const ranking = {
      scannedAt: "2026-11-26T12:00:00.000Z",
      baseSha: "a".repeat(40),
      coverage: "partial",
      warnings: [
        "XenForo security announcements could not be checked; review the official announcements feed.",
      ],
      candidates: [],
    };
    dependencies.collect.mockResolvedValueOnce({
      snapshot: ranking,
      artifact: { status: "matched" },
    });
    dependencies.writeRanking.mockResolvedValueOnce(ranking);
    const previous = {
      ...ranking,
      candidates: [bulletin],
    };
    dependencies.readRanking.mockResolvedValueOnce(previous);

    await expect(
      renovateAutomationActivities.refreshRenovateRanking(),
    ).resolves.toMatchObject({ total: 0 });
    expect(dependencies.collect).toHaveBeenCalledWith(
      expect.any(Date),
      previous,
    );
  });
});
