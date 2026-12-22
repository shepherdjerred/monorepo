import { describe, expect, test } from "vitest";
import {
  AGENT_IDENTITY_HEADER,
  AgentCostProvenanceSchema,
  AgentEnvelopeSchema,
  AgentHarnessSchema,
  AgentIdentityHeaderError,
  AgentKeySchema,
  AgentKindSchema,
  AgentLinkInputSchema,
  AgentLinkKindSchema,
  AgentLinkSummarySchema,
  AgentMetadataSchema,
  AgentStatusSchema,
  AgentUsageSummarySchema,
  AgentWorktreeRemovedInputSchema,
  AgentWorktreeReportSchema,
  HerdrPriorityLevelSchema,
  KNOWN_AGENT_HARNESSES,
  MAX_AGENT_IDENTITY_HEADER_CHARS,
  MAX_PLAN_CONTENT_BYTES,
  RegisterAgentInputSchema,
  UpsertAgentLinksInputSchema,
  decodeAgentIdentityHeader,
  encodeAgentIdentityHeader,
} from "./schema.ts";
import { UpsertPlanInputSchema } from "./registry-contract.ts";

describe("agent identity schemas", () => {
  test("AgentKeySchema accepts canonical namespace:id keys and rejects malformed keys", () => {
    for (const valid of [
      "claude-code:sess-123",
      "codex:019d97f5-a847-7050-87e1-c9799a2003a4",
      "human:jerred",
      "runner.v1:job_42/step:1",
      "0system:boot",
    ]) {
      expect(AgentKeySchema.parse(valid)).toBe(valid);
    }

    for (const invalid of [
      "",
      "no-colon",
      ":missing-namespace",
      "namespace:",
      "Uppercase:id",
      "-leading-dash:id",
      "codex:has space",
      `codex:${"a".repeat(500)}`,
    ]) {
      expect(AgentKeySchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("enum schemas enforce exact sets", () => {
    expect(AgentKindSchema.options).toEqual([
      "human",
      "agent",
      "runner",
      "system",
    ]);
    expect(AgentStatusSchema.options).toEqual([
      "active",
      "idle",
      "blocked",
      "ended",
      "stale",
    ]);
    expect(AgentCostProvenanceSchema.options).toEqual([
      "api_billed",
      "subscription_quota",
    ]);
    expect(AgentLinkKindSchema.options).toEqual([
      "tracker_issue",
      "forum_post",
      "incident",
      "alert",
      "artifact",
      "plan",
      "pr",
      "commit",
      "delivery",
      "report",
      "trace",
      "session_archive",
    ]);
    expect(AgentKindSchema.safeParse("bot").success).toBe(false);
    expect(AgentStatusSchema.safeParse("running").success).toBe(false);
    expect(AgentCostProvenanceSchema.safeParse("free").success).toBe(false);
    expect(AgentLinkKindSchema.safeParse("url").success).toBe(false);
  });

  test("AgentHarnessSchema accepts known harnesses and arbitrary non-empty strings", () => {
    for (const harness of KNOWN_AGENT_HARNESSES) {
      expect(AgentHarnessSchema.parse(harness)).toBe(harness);
    }
    expect(AgentHarnessSchema.parse("future-harness-v2")).toBe(
      "future-harness-v2",
    );
    expect(AgentHarnessSchema.safeParse("").success).toBe(false);
    expect(AgentHarnessSchema.safeParse("   ").success).toBe(false);
    expect(AgentHarnessSchema.safeParse("x".repeat(201)).success).toBe(false);
  });

  test("AgentMetadataSchema accepts the full superset of metadata fields and rejects unknown keys", () => {
    const full = {
      harness: "claude-code",
      harnessVersion: "2.1.12",
      model: "claude-opus-4-6",
      effort: "high",
      sessionId: "sess-1",
      sessionFile: "/home/jerred/.claude/projects/repo/sess-1.jsonl",
      sessionLink: "https://claude.ai/code/sess-1",
      executable: "/usr/local/bin/claude",
      hostname: "karpathy.local",
      machineId: "karpathy",
      platform: "darwin",
      launchId: "11111111-2222-3333-4444-555555555555",
      branch: "feat/central-agent-registry",
      worktree:
        "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
      repoHead: "0123456789abcdef",
      cwd: "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
      herdrCoreId: "core-1",
      herdrWorkspace: "ws-legacy",
      hcTerminal: "t7",
      hcAddress: "unix:///tmp/hc.sock",
      herdrSpace: "sp-1",
      herdrSpaceName: "monorepo",
      herdrTab: "tab-1",
      herdrTabName: "agent-registry",
      herdrPane: "pane-1",
      herdrAgentName: "Connected Graph Builder",
      herdrTask: "Implement PR 2 agent enrichments",
      herdrPinned: true,
      herdrStatusOverride: "needs_review",
      parentKey: "codex:parent-1",
      plan: "central-agent-registry",
      brimSessionId: "brim-123",
      costProvenance: "subscription_quota" as const,
    };

    expect(AgentMetadataSchema.parse(full)).toEqual(full);
    expect(
      AgentMetadataSchema.safeParse({ ...full, unexpectedField: "nope" })
        .success,
    ).toBe(false);
  });

  test("AgentEnvelopeSchema defaults metadata and validates strict shape", () => {
    const parsed = AgentEnvelopeSchema.parse({
      key: "antigravity:conv-1",
      kind: "agent",
      name: "  antigravity  ",
    });
    expect(parsed).toEqual({
      key: "antigravity:conv-1",
      kind: "agent",
      name: "antigravity",
      metadata: {},
    });
    expect(
      AgentEnvelopeSchema.safeParse({
        key: "antigravity:conv-1",
        kind: "agent",
        name: "antigravity",
        extra: true,
      }).success,
    ).toBe(false);
  });

  test("worktree, link, and registration schemas validate expected shapes", () => {
    const link = AgentLinkInputSchema.parse({
      kind: "tracker_issue",
      ref: "AI-42",
      title: "Build central agent registry",
      url: "https://tracker.tailnet.ts.net/issues/AI-42",
      source: "tracker",
      role: "author",
      metadata: { team: "AI" },
    });
    expect(link.ref).toBe("AI-42");

    const worktree = AgentWorktreeReportSchema.parse({
      machineId: "karpathy",
      hostname: "karpathy.local",
      path: "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
      repo: "monorepo",
      branch: "central-agent-registry",
      headSha: "abc1234",
      dirty: true,
      agentKey: "codex:thread-1",
      createdByAgent: true,
      observedAt: "2026-12-06T22:49:01Z",
    });
    expect(worktree.machineId).toBe("karpathy");
    expect(worktree.createdByAgent).toBe(true);

    const removed = AgentWorktreeRemovedInputSchema.parse({
      machineId: "karpathy",
      path: "/Users/jerred/.herdr/worktrees/monorepo/old",
    });
    expect(removed.path).toBe("/Users/jerred/.herdr/worktrees/monorepo/old");

    const registration = RegisterAgentInputSchema.parse({
      agent: {
        key: "codex:thread-1",
        kind: "agent",
        name: "codex",
      },
      status: "active",
      source: "toolkit",
      links: [link],
    });
    expect(registration.agent.metadata).toEqual({});

    const upsert = UpsertAgentLinksInputSchema.parse({
      agentKey: "codex:thread-1",
      links: [link],
    });
    expect(upsert.links).toHaveLength(1);
    expect(
      UpsertAgentLinksInputSchema.safeParse({
        agentKey: "codex:thread-1",
        links: [],
      }).success,
    ).toBe(false);
  });
});

describe("x-agent-identity header codec", () => {
  test("round-trips envelopes including UTF-8 characters and matches Buffer base64", () => {
    expect(AGENT_IDENTITY_HEADER).toBe("x-agent-identity");
    const envelope = {
      key: "claude-code:sess-42",
      kind: "agent" as const,
      name: "Claude — café 🚀",
      metadata: {
        harness: "claude-code",
        hostname: "karpathy",
        machineId: "karpathy",
        branch: "feat/café",
      },
    };
    const encoded = encodeAgentIdentityHeader(envelope);
    expect(encoded).toBe(
      Buffer.from(JSON.stringify(envelope), "utf8").toString("base64"),
    );
    expect(decodeAgentIdentityHeader(encoded)).toEqual(envelope);
  });

  test("rejects invalid envelopes when encoding", () => {
    expect(() =>
      encodeAgentIdentityHeader({
        key: "invalid-key",
        kind: "agent",
        name: "bad",
      }),
    ).toThrow(AgentIdentityHeaderError);
  });

  test("rejects empty, malformed, oversized, or schema-invalid header values", () => {
    expect(() => decodeAgentIdentityHeader("")).toThrow(
      AgentIdentityHeaderError,
    );
    expect(() => decodeAgentIdentityHeader("not-valid-base64!!!")).toThrow(
      AgentIdentityHeaderError,
    );
    expect(() =>
      decodeAgentIdentityHeader(Buffer.from("{not-json").toString("base64")),
    ).toThrow(AgentIdentityHeaderError);
    expect(() =>
      decodeAgentIdentityHeader(
        Buffer.from(JSON.stringify({ key: "bad", kind: "agent" })).toString(
          "base64",
        ),
      ),
    ).toThrow(AgentIdentityHeaderError);
    expect(() =>
      decodeAgentIdentityHeader(
        "A".repeat(MAX_AGENT_IDENTITY_HEADER_CHARS + 4),
      ),
    ).toThrow(AgentIdentityHeaderError);
  });
});

describe("enrichment and plan schemas", () => {
  test("rejects invalid Herdr metadata field values", () => {
    expect(AgentMetadataSchema.safeParse({ herdrAgentName: "" }).success).toBe(
      false,
    );
    expect(AgentMetadataSchema.safeParse({ herdrTask: "" }).success).toBe(
      false,
    );
    expect(
      AgentMetadataSchema.safeParse({ herdrStatusOverride: "" }).success,
    ).toBe(false);
    expect(AgentMetadataSchema.safeParse({ herdrPinned: "yes" }).success).toBe(
      false,
    );
  });

  test("validates HerdrPriorityLevel, AgentLinkSummary, AgentUsageSummary, and UpsertPlanInput", () => {
    expect(HerdrPriorityLevelSchema.options).toEqual([
      "p0",
      "p1",
      "p2",
      "p3",
      "p4",
      "later",
    ]);
    expect(
      AgentLinkSummarySchema.parse({
        kind: "pr",
        role: "authored",
        refId: "shepherdjerred/monorepo#5201",
        title: "Connected graph",
        url: "https://github.com/shepherdjerred/monorepo/pull/5201",
        status: "open",
      }).kind,
    ).toBe("pr");
    expect(
      AgentUsageSummarySchema.parse({
        turns: 4,
        inputTokens: 1000,
        cachedInputTokens: 200,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 400,
        reasoningTokens: 50,
        totalTokens: 1400,
        costUsd: 0.12,
        lastSeenAt: "2026-12-20T12:00:00.000Z",
        billingMode: "api",
        providers: ["openai"],
        models: ["gpt-5.4"],
      }).turns,
    ).toBe(4);

    expect(
      UpsertPlanInputSchema.safeParse({
        agentKey: "claude-code:sess-1",
        title: "Plan",
        sourcePath: "/plans/p.md",
        content: "# Plan\n\nBody",
      }).success,
    ).toBe(true);
    expect(
      UpsertPlanInputSchema.safeParse({
        agentKey: "claude-code:sess-1",
        title: "Plan",
        sourcePath: "/plans/p.md",
      }).success,
    ).toBe(false);
    expect(
      UpsertPlanInputSchema.safeParse({
        agentKey: "claude-code:sess-1",
        title: "Plan",
        sourcePath: "/plans/p.md",
        content: "x".repeat(MAX_PLAN_CONTENT_BYTES + 1),
      }).success,
    ).toBe(false);
  });
});
