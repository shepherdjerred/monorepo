import { beforeEach, describe, expect, test, vi } from "vitest";

import { renovateAutomationActivities } from "./index.ts";

const dependencies = vi.hoisted(() => ({
  collect: vi.fn(),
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
});
