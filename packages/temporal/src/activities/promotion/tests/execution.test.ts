import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promotionConfig } from "#config/promotion.ts";
import { promotionRunBlocked } from "#shared/promotion/model.ts";
import type * as StoreModule from "#activities/promotion/store.ts";
import { promotionPrompt } from "#activities/promotion/prompt.ts";
import { promotionTaskFiles } from "#activities/promotion/publication/task-files.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import {
  promotionAgentActivities,
  promotionControlActivities,
} from "#activities/promotion/index.ts";
import { runPromotionAgent } from "#activities/promotion/agent.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import {
  promotionStore,
  readPromotionState,
  updatePromotionState,
} from "#activities/promotion/store.ts";

vi.mock("#config/promotion.ts", () => ({ promotionConfig: vi.fn() }));
vi.mock("#activities/promotion/agent.ts", () => ({
  runPromotionAgent: vi.fn(),
}));
vi.mock("#activities/promotion/store.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof StoreModule>()),
  promotionStore: vi.fn(),
}));

function environment(workflowId = "storm-promotion/pmc") {
  return new MockActivityEnvironment({
    workflowExecution: { workflowId, runId: "fixture-run" },
  });
}

async function execute(
  mode: Parameters<typeof promotionAgentActivities.executePromotion>[0]["mode"],
  workflowId?: string,
) {
  const activity = promotionAgentActivities.executePromotion;
  return await environment(workflowId).run(activity, { targetId: "pmc", mode });
}

async function inspect() {
  const activity = promotionControlActivities.inspectPromotionTick;
  return await environment().run(activity);
}

async function seedLargeHistory() {
  const text = `baseline-only-${"x".repeat(120_000)}`;
  return await updatePromotionState(promotionStore(), "pmc", (state) => ({
    ...state,
    attempts: Array.from({ length: 60 }, (_, index) => ({
      occurrenceId: `storm-promotion/pmc/run-${String(index)}`,
      attemptedAt: "2026-10-25T12:00:00.000Z",
      settledAt: "2026-10-25T12:00:01.000Z",
      status: "verified" as const,
      contentHash: "fixture",
      receiptUrl: promotionTarget("pmc").url,
      evidenceKey: "private/receipt.png",
      beforeSubmission: [
        {
          id: crypto.randomUUID(),
          url: promotionTarget("pmc").url,
          capturedAt: "2026-10-25T12:00:00.000Z",
          text,
        },
      ],
    })),
  }));
}

function independentRedditDestinations() {
  it("dispatches a sibling while a direct post cools down and another composer fails", async () => {
    const cooling = "reddit-minecraftserver";
    const broken = "reddit-minecraftserverfinder";
    const ready = "reddit-minecraftservers";
    vi.mocked(promotionConfig).mockResolvedValue({
      ...(await promotionConfig()),
      enabledTargets: [cooling, broken, ready],
    });
    const control = promotionControlActivities.managePromotion;
    await environment().run(control, { operation: "pause", targetId: cooling });
    const notBefore = new Date(Date.now() + 86_400_000).toISOString();
    await environment().run(control, {
      operation: "resume",
      targetId: cooling,
      notBefore,
    });
    const run = (targetId: string) =>
      environment(`storm-promotion/${targetId}`).run(
        promotionAgentActivities.executePromotion,
        { targetId, mode: "run" },
      );
    const before = await inspect();
    expect(before.dueTargetIds).toEqual([broken, ready]);
    await expect(run(cooling)).resolves.toMatchObject({ status: "deferred" });
    expect(runPromotionAgent).not.toHaveBeenCalled();
    const agent = vi.mocked(runPromotionAgent);
    agent.mockRejectedValueOnce(new Error("Composer unavailable"));
    await expect(run(broken)).resolves.toMatchObject({ status: "blocked" });
    const after = await inspect();
    expect(after.dueTargetIds).toContain(ready);
    await run(ready);
    expect(agent.mock.calls.map(([task]) => task.target.id)).toEqual([
      broken,
      ready,
    ]);
    expect(await readPromotionState(promotionStore(), cooling)).toMatchObject({
      paused: false,
      nextEligibleAt: notBefore,
      attempts: [],
    });
  });
}

function standalonePromptTests() {
  it.each([
    ["reddit-mcservers", "mcservers", "needs the flair SMP"],
    [
      "reddit-minecraftserver",
      "MinecraftServer",
      "needs the flair Advertising",
    ],
    [
      "reddit-minecraftserverfinder",
      "MinecraftServerFinder",
      "needs the flair Advertising",
    ],
    [
      "reddit-minecraftservers",
      "MinecraftServers",
      "emoji:grass_block: Java & emoji:bedrock: Bedrock",
    ],
    ["reddit-minecraftsmps", "MinecraftSMPs", "Flair is optional here"],
    ["reddit-minecraft-realms", "Minecraft_Realms", "Flair is optional here"],
    ["reddit-smp", "smp", "Flair is optional here"],
  ])(
    "routes %s to its native composer and assigned flair",
    async (targetId, community, flair) => {
      const text = promotionPrompt({
        target: promotionTarget(targetId),
        state: await seedLargeHistory(),
        mode: "run",
        content: "Approved",
      });
      expect(text).toContain(`https://www.reddit.com/r/${community}/submit/`);
      expect(text).toContain(flair);
      expect(text).toContain("?created=t3_<id>");
      expect(text).not.toContain("Use old.reddit.com for Reddit");
    },
  );
}

describe("promotion execution boundaries", () => {
  independentRedditDestinations();
  standalonePromptTests();
  beforeEach(() => {
    vi.stubEnv("TEMPORAL_NAMESPACE", "prod");
    vi.mocked(promotionStore).mockReturnValue(memoryPromotionStore());
    vi.mocked(promotionConfig).mockResolvedValue({
      enabled: true,
      available: true,
      enabledTargets: ["pmc"],
      model: "fixture",
      maxSteps: 1,
      timeoutMinutes: 1,
      monthlySolverUsd: 0,
      dailySpendUsd: 5,
    });
    vi.mocked(runPromotionAgent).mockReset();
    vi.mocked(runPromotionAgent).mockResolvedValue({
      browserTrace: [],
      result: {
        status: "deferred",
        summary: "Site requests waiting",
        performedAction: false,
        nextEligibleAt: null,
        preparedContent: "",
        evidence: [],
        receipt: null,
      },
      usage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      },
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(["status", "pause", "resume"] as const)(
    "keeps %s results bounded without discarding stored receipt baselines",
    async (operation) => {
      await seedLargeHistory();
      const activity = promotionControlActivities.managePromotion;
      const result = await environment().run(activity, {
        operation,
        targetId: "pmc",
      });
      const encoded = JSON.stringify(result);
      expect(encoded.length).toBeLessThan(100_000);
      expect(encoded).not.toContain("baseline-only");
      expect(result[0]?.attemptCount).toBe(60);
      expect(result[0]?.attempts).toHaveLength(50);
      expect(result[0]?.attempts[0]?.evidenceKey).toBe("private/receipt.png");
      expect(result[0]?.paused).toBe(operation === "pause");
      const stored = await readPromotionState(promotionStore(), "pmc");
      expect(stored.attempts).toHaveLength(60);
      expect(
        stored.attempts[0]?.beforeSubmission[0]?.text.length,
      ).toBeGreaterThan(120_000);
    },
  );

  it("omits historical page bodies from the next agent's prompt", async () => {
    const state = await seedLargeHistory();
    const prompt = promotionPrompt({
      target: promotionTarget("pmc"),
      state,
      content: "Approved fixture copy",
      mode: "run",
    });
    expect(prompt.length).toBeLessThan(100_000);
    expect(prompt).not.toContain("baseline-only");
    const files = promotionTaskFiles({
      target: promotionTarget("pmc"),
      state,
      content: "Approved fixture copy",
      mode: "run",
      previous: null,
    });
    expect(files["history.json"]).toContain("run-59");
    expect(files["history.json"]).not.toContain("baseline-only");
    expect(files["history.json"]).not.toContain('"storm-promotion/pmc/run-0"');
  });

  it("selects the modern blank composer only for an r/mcservers publishing preview", async () => {
    const state = await seedLargeHistory();
    const input = { state, mode: "preview" as const, content: "Approved copy" };
    const modern = promotionPrompt({
      ...input,
      target: promotionTarget("reddit-mcservers"),
    });
    expect(modern).toContain("https://www.reddit.com/r/mcservers/submit/");
    expect(modern).toContain("Leave the title and body empty");
    for (const assignment of [
      {
        target: promotionTarget("reddit-mcservers"),
        mode: "reconcile" as const,
      },
      {
        target: promotionTarget("pmc"),
        mode: "preview" as const,
      },
    ]) {
      const old = promotionPrompt({ ...input, ...assignment });
      expect(old).toContain("Use old.reddit.com for Reddit");
      expect(old).not.toContain("https://www.reddit.com/r/mcservers/submit/");
    }
  });

  it("rejects a foreign Workflow identity before acquiring a target claim", async () => {
    await expect(execute("reconcile", "manual/foreign")).rejects.toThrow(
      "Workflow ID",
    );
    const state = await readPromotionState(promotionStore(), "pmc");
    expect(state.lock).toBeNull();
    expect(state.lastOccurrenceId).toBeNull();
    expect(runPromotionAgent).not.toHaveBeenCalled();
  });

  it.each([null, "2026-01-01T00:00:00.000Z"])(
    "waits one interval after a site cooldown report without a future deadline (%s)",
    async (nextEligibleAt) => {
      await updatePromotionState(promotionStore(), "pmc", (state) => ({
        ...state,
        nextEligibleAt,
      }));
      const result = await execute("run");
      expect(result.status).toBe("blocked");
      expect(result.summary).toContain("without an end date");
      const tick = await inspect();
      expect(tick.dueTargetIds).not.toContain("pmc");
      const state = await readPromotionState(promotionStore(), "pmc");
      expect(state.lock).toBeNull();
      expect(promotionRunBlocked(state)).toBe(false);
      const wait = Date.parse(state.nextEligibleAt ?? "") - Date.now();
      expect(wait).toBeGreaterThan(86_400_000);
      expect(wait).toBeLessThan(90_000_000);
    },
  );

  it("checks a saved deadline before invoking the executor", async () => {
    const nextEligibleAt = new Date(Date.now() + 3_600_000).toISOString();
    await updatePromotionState(promotionStore(), "pmc", (state) => ({
      ...state,
      nextEligibleAt,
    }));
    const result = await execute("run");
    expect(result.status).toBe("deferred");
    const state = await readPromotionState(promotionStore(), "pmc");
    expect(state.nextEligibleAt).toBe(nextEligibleAt);
    expect(state.blockedReason).toBeNull();
    expect(state.lock).toBeNull();
    expect(runPromotionAgent).not.toHaveBeenCalled();
  });
  it("applies the receipt interval and buffer before dispatch even without a saved deadline", async () => {
    await seedLargeHistory();
    const recent = new Date().toISOString();
    await updatePromotionState(promotionStore(), "pmc", (state) => ({
      ...state,
      nextEligibleAt: null,
      attempts: state.attempts.slice(-1).map((attempt) => ({
        ...attempt,
        attemptedAt: recent,
        settledAt: recent,
      })),
    }));
    const result = await execute("run");
    expect(result.status).toBe("deferred");
    expect(result.summary).toContain("Caller schedule");
    expect(runPromotionAgent).not.toHaveBeenCalled();
    const tick = await inspect();
    expect(tick.dueTargetIds).not.toContain("pmc");
  });
  it("invokes the selected action without an agent policy preflight", async () => {
    vi.mocked(runPromotionAgent).mockResolvedValueOnce({
      browserTrace: [],
      result: {
        status: "blocked",
        summary: "Native bump control is not present",
        performedAction: false,
        nextEligibleAt: null,
        preparedContent: "",
        evidence: [],
        receipt: null,
      },
      usage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      },
    });
    const result = await execute("run");
    expect(runPromotionAgent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        target: expect.objectContaining({ id: "pmc", action: "bump" }),
        mode: "run",
        state: expect.objectContaining({ preflight: null, attempts: [] }),
      }),
    );
    expect(result.summary).toBe("Native bump control is not present");
  });
});
