import { describe, expect, it, vi } from "vitest";
import { ProviderBudgetExceeded } from "#lib/agent-runner/provider-budget.ts";
import { readAiProviderBudgetDeferredCount } from "#observability/metrics-ai-budget.ts";
import { failPromotionAgent } from "./agent-failure.ts";
import { cleanupPromotionResources, runPromotionAgent } from "./agent.ts";
import { promotionMaintenanceContext, promotionTarget } from "./manifest.ts";
import { initialPromotionState } from "#shared/promotion/model.ts";
import { memoryPromotionStore } from "./test-support.ts";

describe("promotion cleanup", () => {
  it.each([
    {
      targetId: "minecraft-menu",
      action: "pending" as const,
      mode: "run" as const,
      error: "no assigned action",
    },
    {
      targetId: "discord-level-ads",
      action: "pending" as const,
      mode: "preview" as const,
      error: "no assigned action",
    },
    {
      targetId: "pmc",
      action: "inspect" as const,
      mode: "run" as const,
      error: "Inspection assignments",
    },
  ])(
    "rejects an unassigned execution before opening a transport: %j",
    async ({ targetId, action, mode, error }) => {
      await expect(
        runPromotionAgent({
          target: { ...promotionTarget(targetId), action },
          state: initialPromotionState(targetId, 900),
          occurrenceId: "fixture",
          mode,
          store: memoryPromotionStore(),
        }),
      ).rejects.toThrow(error);
    },
  );
  it("includes recorded manual receipts while excluding account locators", async () => {
    const context = await promotionMaintenanceContext();
    expect(context).toContain("2026-10-25 22:15:21 UTC");
    expect(context).not.toContain("## Accounts");
    expect(context).not.toContain("cajum4hu3zrd3hxzuyp5qgwhw4");
  });
  it.each(["run", "reconcile"] as const)(
    "rejects a profile override in %s before opening a browser",
    async (mode) => {
      await expect(
        runPromotionAgent({
          target: promotionTarget("pmc"),
          state: initialPromotionState("pmc", 900),
          occurrenceId: "fixture",
          mode,
          store: memoryPromotionStore(),
          browserProfile: "existing-session",
        }),
      ).rejects.toThrow("only in preview");
    },
  );
  it("attempts all resources without replacing a completed publication outcome", async () => {
    const closed = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("Tab already gone"));
    const removed = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const report = vi.fn();
    const finish = async () => {
      try {
        return "verified";
      } finally {
        await cleanupPromotionResources(
          [
            ["tab", closed],
            ["workspace", removed],
          ],
          report,
        );
      }
    };
    expect(await finish()).toBe("verified");
    expect(removed).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith("tab", expect.any(Error));
  });

  it("records provider budget deferral metric in failPromotionAgent", async () => {
    const store = memoryPromotionStore();
    const before = await readAiProviderBudgetDeferredCount(
      "storm-promotion",
      "project_spend_limit_exceeded",
    );

    await expect(
      failPromotionAgent({
        error: new ProviderBudgetExceeded("project_spend_limit_exceeded"),
        workload: "storm-promotion",
        health: {
          store,
          targetId: "pmc",
          occurrenceId: "occ-budget-test",
          mode: "run",
        },
        diagnostic: {
          store,
          occurrenceId: "occ-budget-test",
          tokens: [],
          diagnostic: { error: "budget" },
        },
      }),
    ).rejects.toMatchObject({
      nonRetryable: true,
      type: "ProviderBudgetDeferred",
    });

    const after = await readAiProviderBudgetDeferredCount(
      "storm-promotion",
      "project_spend_limit_exceeded",
    );
    expect(after).toBe(before + 1);
  });
});
