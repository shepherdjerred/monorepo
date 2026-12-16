import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { generateHybridIdentity, identityToRecipient } from "age-encryption";
import { afterEach, describe, expect, test } from "vitest";
import { AgentsRegistryError } from "@shepherdjerred/agent-identity/client";
import type {
  RegisterAgentExpandedInput,
  UpsertPlanInput,
} from "@shepherdjerred/agent-identity/registry-contract";
import { makeMockRegisterOutput } from "#test/lib/agent/mock-registry.ts";
import {
  defaultAgentReporterPaths,
  recordRegisteredPlan,
} from "#lib/agent/state.ts";
import {
  createOpener,
  createSealer,
  sha256Hex,
} from "#lib/brim/sync/crypto.ts";
import { createMemoryObjectStore } from "#lib/brim/sync/object-store.ts";
import {
  discoverPlanFiles,
  extractPlanTitle,
  planS3Key,
  syncPlanFiles,
} from "#lib/brim/sync/plans.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("brim plan-file preservation", () => {
  test("discovers Claude, Antigravity, registered plans.json, and TRACKER_ACTOR_PLAN files", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "brim-plans-"));
    tempDirs.push(home);
    const reporter = defaultAgentReporterPaths(home);

    const claudePlan = path.join(
      home,
      ".claude",
      "plans",
      "nested",
      "feature.md",
    );
    const agyPlan = path.join(
      home,
      ".gemini",
      "antigravity-cli",
      "brain",
      "conv-123",
      "implementation_plan.md",
    );
    const agyWalkthrough = path.join(
      home,
      ".gemini",
      "antigravity-cli",
      "brain",
      "conv-123",
      "walkthrough.md",
    );
    const registeredPlan = path.join(home, "custom", "my-plan.md");
    const envPlan = path.join(home, "custom", "env-plan.md");

    for (const file of [
      claudePlan,
      agyPlan,
      agyWalkthrough,
      registeredPlan,
      envPlan,
    ]) {
      await mkdir(path.dirname(file), { recursive: true });
      await Bun.write(file, `# Plan for ${path.basename(file)}\nBody\n`);
    }

    await recordRegisteredPlan(reporter.plansFile, {
      path: registeredPlan,
      agentKey: "codex:thread-77",
      title: "Explicit Plan Title",
      recordedAt: "2026-12-06T00:00:00.000Z",
    });

    const discovered = await discoverPlanFiles({
      home,
      machineId: "macbook",
      environment: {
        TRACKER_ACTOR_PLAN: envPlan,
        CODEX_THREAD_ID: "thread-env",
      },
    });

    expect(discovered).toHaveLength(5);
    expect(
      discovered.find((p) => p.sourcePath === path.resolve(agyPlan)),
    ).toMatchObject({
      agentKey: "antigravity:conv-123",
      origin: "antigravity",
    });
    expect(
      discovered.find((p) => p.sourcePath === path.resolve(agyWalkthrough)),
    ).toMatchObject({
      agentKey: "antigravity:conv-123",
      origin: "antigravity",
    });
    expect(
      discovered.find((p) => p.sourcePath === path.resolve(claudePlan)),
    ).toMatchObject({ agentKey: "claude-code:feature", origin: "claude" });
    expect(
      discovered.find((p) => p.sourcePath === path.resolve(registeredPlan)),
    ).toMatchObject({
      agentKey: "codex:thread-77",
      title: "Explicit Plan Title",
      origin: "registered",
    });
    expect(
      discovered.find((p) => p.sourcePath === path.resolve(envPlan)),
    ).toMatchObject({ agentKey: "codex:thread-env", origin: "env" });
  });
});

describe("brim plan-file encryption & registration", () => {
  test("seals, uploads to plans/v1/..., round-trips through opener, registers via plans.upsert, and skips unchanged files", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "brim-plans-sync-"));
    tempDirs.push(home);

    const identity = await generateHybridIdentity();
    const recipient = await identityToRecipient(identity);
    const seal = createSealer(recipient);
    const open = createOpener(identity);
    const store = createMemoryObjectStore();

    const planFile = path.join(home, ".claude", "plans", "registry-rollout.md");
    await mkdir(path.dirname(planFile), { recursive: true });
    const markdownV1 = "# Registry Rollout Plan\n\nStep 1: Ship toolkit.\n";
    await Bun.write(planFile, markdownV1);

    const upserted: UpsertPlanInput[] = [];
    const registeredAgents: RegisterAgentExpandedInput[] = [];
    let failFirstNotFound = true;

    const agentsClient = {
      async register(input: RegisterAgentExpandedInput) {
        expect(this).toBe(agentsClient);
        registeredAgents.push(input);
        return makeMockRegisterOutput(input, {
          machineId: "karpathy",
          harness: "claude-code",
          status: "ended",
        });
      },
      upsertPlan: async (input: UpsertPlanInput) => {
        if (failFirstNotFound) {
          failFirstNotFound = false;
          throw new AgentsRegistryError("trpc", "Agent not found", {
            procedure: "plans.upsert",
            url: "https://agents.example/trpc/plans.upsert",
            status: 404,
            trpcCode: "NOT_FOUND",
          });
        }
        upserted.push(input);
        return {
          id: "44444444-4444-4444-8444-444444444444",
          agentId: "11111111-1111-4111-8111-111111111111",
          agentKey: input.agentKey,
          title: input.title,
          sourcePath: input.sourcePath,
          machineId: input.machineId ?? null,
          artifactId: null,
          artifactUrl: null,
          s3Key: input.s3Key,
          sha256: input.sha256,
          bytes: input.bytes,
          createdAt: "2026-12-06T00:00:00.000Z",
          updatedAt: "2026-12-06T00:00:00.000Z",
        };
      },
    };

    const statePath = path.join(
      home,
      ".toolkit",
      "brim-sync",
      "plans-state.json",
    );
    const first = await syncPlanFiles({
      home,
      machineId: "karpathy",
      store,
      seal,
      statePath,
      environment: {},
      agentsClient,
    });

    expect(first.errors).toEqual([]);
    expect(first).toMatchObject({
      scanned: 1,
      uploaded: 1,
      skipped: 0,
      registered: 1,
    });
    expect(registeredAgents).toHaveLength(1);
    expect(registeredAgents[0]).toMatchObject({ createOnly: true });
    expect(upserted).toHaveLength(1);

    const expectedHash = sha256Hex(markdownV1);
    const expectedKey = planS3Key(
      "karpathy",
      "claude-code:registry-rollout",
      expectedHash,
    );
    expect(expectedKey).toBe(
      `plans/v1/karpathy/claude-code:registry-rollout/${expectedHash}.md.age`,
    );
    expect(upserted[0]).toMatchObject({
      agentKey: "claude-code:registry-rollout",
      title: "Registry Rollout Plan",
      s3Key: expectedKey,
      sha256: expectedHash,
      bytes: Buffer.byteLength(markdownV1, "utf8"),
    });

    const ciphertext = store.objects.get(expectedKey);
    expect(ciphertext).toBeDefined();
    if (ciphertext === undefined) throw new Error("missing ciphertext");
    const decrypted = new TextDecoder("utf-8", { fatal: true }).decode(
      await open(ciphertext),
    );
    expect(decrypted).toBe(markdownV1);

    // Second run with unchanged content skips upload & registration.
    const second = await syncPlanFiles({
      home,
      machineId: "karpathy",
      store,
      seal,
      statePath,
      environment: {},
      agentsClient,
    });
    expect(second).toMatchObject({
      scanned: 1,
      uploaded: 0,
      skipped: 1,
      registered: 0,
      errors: [],
    });

    // Editing the file uploads a new content-addressed blob.
    const markdownV2 = "# Registry Rollout Plan v2\n\nStep 2: Verify.\n";
    await Bun.write(planFile, markdownV2);
    const third = await syncPlanFiles({
      home,
      machineId: "karpathy",
      store,
      seal,
      statePath,
      environment: {},
      agentsClient,
    });
    expect(third).toMatchObject({
      scanned: 1,
      uploaded: 1,
      skipped: 0,
      registered: 1,
      errors: [],
    });
    expect(store.objects.size).toBe(2);
    expect(extractPlanTitle("plain text\nno heading", "/tmp/my-notes.md")).toBe(
      "my-notes",
    );
  });
});

describe("antigravity conversation parents", () => {
  test("registers an Antigravity child from parent_conversation_id without counting a plan upload", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "brim-plans-agy-"));
    tempDirs.push(home);
    const dbPath = path.join(
      home,
      ".gemini",
      "antigravity-cli",
      "conversation_summaries.db",
    );
    await mkdir(path.dirname(dbPath), { recursive: true });
    const db = new Database(dbPath);
    db.run(
      "CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '', workspace_uris text NOT NULL, parent_conversation_id text NOT NULL DEFAULT '', nesting_depth integer NOT NULL DEFAULT 0)",
    );
    const insert = db.prepare(
      "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)",
    );
    insert.run("root-conv", "Root", "", "", 0);
    insert.run("child-conv", "Child session", "", "root-conv", 1);
    insert.run("self-conv", "Self", "", "self-conv", 1);
    db.close();

    const identity = await generateHybridIdentity();
    const seal = createSealer(await identityToRecipient(identity));
    const registered: RegisterAgentExpandedInput[] = [];
    const report = await syncPlanFiles({
      home,
      machineId: "macbook",
      store: createMemoryObjectStore(),
      seal,
      statePath: path.join(home, "plans-state.json"),
      environment: {},
      now: () => new Date("2026-12-15T00:00:00.000Z"),
      agentsClient: {
        async register(input: RegisterAgentExpandedInput) {
          registered.push(input);
          return makeMockRegisterOutput(input, { status: "ended" });
        },
        upsertPlan: () => {
          throw new Error("no plan files to upsert");
        },
      },
    });

    expect(report).toMatchObject({
      scanned: 0,
      uploaded: 0,
      registered: 0,
      errors: [],
    });
    expect(registered).toEqual([
      {
        agent: {
          key: "antigravity:child-conv",
          kind: "agent",
          name: "Child session",
          metadata: {
            harness: "antigravity",
            sessionId: "child-conv",
            parentKey: "antigravity:root-conv",
          },
        },
        createOnly: true,
        status: "ended",
        source: "brim-sync:plans",
        observedAt: "2026-12-15T00:00:00.000Z",
      },
    ]);
  });
});
