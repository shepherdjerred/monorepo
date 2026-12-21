import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type {
  AgentPlan,
  UpsertPlanInput,
} from "@shepherdjerred/agent-identity/registry-contract";
import { MAX_PLAN_CONTENT_BYTES } from "@shepherdjerred/agent-identity/schema";
import { syncLocalPlans } from "#lib/agent/daemon/plans-sync.ts";
import { recordRegisteredPlan } from "#lib/agent/state.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function fakeAgentPlan(input: UpsertPlanInput): AgentPlan {
  const now = "2026-12-20T00:00:00.000Z";
  return {
    id: "44444444-4444-4444-8444-444444444444",
    agentId: "11111111-1111-4111-8111-111111111111",
    agentKey: input.agentKey,
    title: input.title,
    sourcePath: input.sourcePath,
    machineId: input.machineId ?? null,
    artifactId: input.artifactId ?? null,
    artifactUrl: input.artifactUrl ?? null,
    s3Key: input.s3Key ?? `plans/v1/agent/${input.sha256 ?? "0".repeat(64)}.md`,
    sha256: input.sha256 ?? "0".repeat(64),
    bytes: input.bytes ?? 0,
    createdAt: now,
    updatedAt: now,
  };
}

describe("syncLocalPlans", () => {
  test("uploads new plans, skips unchanged sha256 tuples, and re-uploads on edits", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "plans-sync-"));
    tempDirs.push(dir);
    const plansFile = path.join(dir, "plans.json");
    const planPath = path.join(dir, "connected-graph.md");
    const v1 = "# Connected Agent Graph\n\nStep 1.\n";
    await Bun.write(planPath, v1);

    await recordRegisteredPlan(plansFile, {
      path: planPath,
      agentKey: "claude-code:sess-1",
      recordedAt: "2026-12-20T01:00:00.000Z",
    });

    const uploads: UpsertPlanInput[] = [];
    const upsertPlan = async (input: UpsertPlanInput): Promise<AgentPlan> => {
      uploads.push(input);
      return fakeAgentPlan(input);
    };

    const first = await syncLocalPlans({
      plansFile,
      machineId: "macbook",
      previousUploaded: [],
      upsertPlan,
      observedAt: "2026-12-20T01:01:00.000Z",
    });
    const shaV1 = createHash("sha256").update(v1, "utf8").digest("hex");
    expect(first.uploadedCount).toBe(1);
    expect(first.skippedCount).toBe(0);
    expect(first.warnings).toEqual([]);
    expect(uploads).toEqual([
      {
        agentKey: "claude-code:sess-1",
        title: "Connected Agent Graph",
        sourcePath: path.resolve(planPath),
        machineId: "macbook",
        content: v1,
        sha256: shaV1,
        bytes: Buffer.byteLength(v1, "utf8"),
      },
    ]);
    expect(first.uploadedPlans).toEqual([
      {
        agentKey: "claude-code:sess-1",
        sourcePath: path.resolve(planPath),
        sha256: shaV1,
        uploadedAt: "2026-12-20T01:01:00.000Z",
      },
    ]);

    // Unchanged plan is skipped on next tick.
    const second = await syncLocalPlans({
      plansFile,
      machineId: "macbook",
      previousUploaded: first.uploadedPlans,
      upsertPlan,
      observedAt: "2026-12-20T01:02:00.000Z",
    });
    expect(second.uploadedCount).toBe(0);
    expect(second.skippedCount).toBe(1);
    expect(uploads).toHaveLength(1);

    // Modified plan triggers a fresh upload with updated sha256.
    const v2 = "# Connected Agent Graph\n\nStep 1 + Step 2.\n";
    await Bun.write(planPath, v2);
    const third = await syncLocalPlans({
      plansFile,
      machineId: "macbook",
      previousUploaded: second.uploadedPlans,
      upsertPlan,
      observedAt: "2026-12-20T01:03:00.000Z",
    });
    const shaV2 = createHash("sha256").update(v2, "utf8").digest("hex");
    expect(third.uploadedCount).toBe(1);
    expect(uploads).toHaveLength(2);
    expect(uploads[1]?.sha256).toBe(shaV2);
    expect(third.uploadedPlans).toEqual([
      {
        agentKey: "claude-code:sess-1",
        sourcePath: path.resolve(planPath),
        sha256: shaV2,
        uploadedAt: "2026-12-20T01:03:00.000Z",
      },
    ]);
  });

  test("skips missing/oversized/invalid entries and retries failed uploads", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "plans-sync-edge-"));
    tempDirs.push(dir);
    const plansFile = path.join(dir, "plans.json");
    const hugePath = path.join(dir, "huge.md");
    const goodPath = path.join(dir, "fallback-stem.md");
    const missingPath = path.join(dir, "gone.md");
    await Bun.write(hugePath, "x".repeat(MAX_PLAN_CONTENT_BYTES + 1));
    await Bun.write(goodPath, "Plain body without heading.\n");

    await Bun.write(
      plansFile,
      JSON.stringify([
        {
          path: hugePath,
          agentKey: "claude-code:sess-1",
          recordedAt: "2026-12-20T01:00:00.000Z",
        },
        {
          path: missingPath,
          agentKey: "claude-code:sess-1",
          recordedAt: "2026-12-20T01:00:00.000Z",
        },
        {
          path: goodPath,
          agentKey: "invalid-key-no-colon",
          recordedAt: "2026-12-20T01:00:00.000Z",
        },
        {
          path: goodPath,
          agentKey: "codex:sess-2",
          recordedAt: "2026-12-20T01:00:00.000Z",
        },
      ]),
    );

    const failed = await syncLocalPlans({
      plansFile,
      machineId: "karpathy",
      previousUploaded: [],
      upsertPlan: async () => {
        throw new Error("temporary 503");
      },
      observedAt: "2026-12-20T01:01:00.000Z",
    });
    expect(failed.uploadedCount).toBe(0);
    expect(failed.uploadedPlans).toEqual([]);
    expect(failed.warnings.some((w) => w.includes("oversized"))).toBe(true);
    expect(failed.warnings.some((w) => w.includes("invalid agentKey"))).toBe(
      true,
    );
    expect(failed.warnings.some((w) => w.includes("temporary 503"))).toBe(true);

    const retried: UpsertPlanInput[] = [];
    const recovered = await syncLocalPlans({
      plansFile,
      machineId: "karpathy",
      previousUploaded: failed.uploadedPlans,
      upsertPlan: async (input) => {
        retried.push(input);
        return fakeAgentPlan(input);
      },
      observedAt: "2026-12-20T01:02:00.000Z",
    });
    expect(recovered.uploadedCount).toBe(1);
    expect(retried[0]?.title).toBe("fallback-stem");
  });
});
