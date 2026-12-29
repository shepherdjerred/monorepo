import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AgentOwnershipOutputSchema,
  AgentPlanContentOutputSchema,
  AgentPlanSchema,
  AgentProfileSchema,
  ListAgentsOutputSchema,
} from "#shared/contract.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import { createLlmGatewayUsageClient } from "#infrastructure/llm-gateway-usage.ts";
import { createMemoryArchive } from "#infrastructure/plan-store.ts";
import { createAgentsServer } from "#server/app.ts";
import { loadAgentsConfig } from "#server/config.ts";
import { TrpcResultSchema } from "#server/trpc-result.ts";

const NOW = new Date("2026-12-20T20:00:00.000Z");
const TOKENS = {
  hub: "hub-secret-token",
  device: "device-secret-token",
  service: "service-secret-token",
  scheduler: "scheduler-secret-token",
} as const;

async function trpcQuery(
  app: ReturnType<typeof createAgentsServer>["app"],
  procedure: string,
  input?: unknown,
  token: string = TOKENS.hub,
) {
  const qs =
    input === undefined
      ? ""
      : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const response = await app.request(`/trpc/${procedure}${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = TrpcResultSchema.parse(await response.json());
  return {
    status: response.status,
    data: body.result?.data,
    error: body.error,
  };
}

async function trpcMutate(
  app: ReturnType<typeof createAgentsServer>["app"],
  procedure: string,
  input: unknown,
  token: string = TOKENS.device,
) {
  const response = await app.request(`/trpc/${procedure}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
  const body = TrpcResultSchema.parse(await response.json());
  return {
    status: response.status,
    data: body.result?.data,
    error: body.error,
  };
}

describe("config loading for LLM Gateway and SeaweedFS S3", () => {
  it("requires S3 settings outside --fixture, ignores partial S3 in --fixture, and parses full settings", () => {
    expect(() =>
      loadAgentsConfig({
        AGENTS_DATABASE_URL: "postgres://postgres@127.0.0.1:5432/agents",
        AWS_ACCESS_KEY_ID: "ambient-dev-key",
      }),
    ).toThrow(/S3_ENDPOINT.*LLM_ARCHIVE_S3_BUCKET.*AWS_SECRET_ACCESS_KEY/u);

    const partialFixture = loadAgentsConfig(
      {
        AGENTS_DATABASE_URL: "postgres://postgres@127.0.0.1:5432/agents",
        AWS_ACCESS_KEY_ID: "ambient-dev-key",
      },
      { fixtureMode: true },
    );
    expect(partialFixture.llmGateway).toBeUndefined();
    expect(partialFixture.s3Archive).toBeUndefined();

    const full = loadAgentsConfig({
      AGENTS_DATABASE_URL: "postgres://postgres@127.0.0.1:5432/agents",
      LLM_GATEWAY_ADMIN_URL:
        "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
      LLM_GATEWAY_ADMIN_TOKEN: "gw-token",
      S3_ENDPOINT: "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
      AWS_ACCESS_KEY_ID: "s3-access",
      AWS_SECRET_ACCESS_KEY: "s3-secret",
      LLM_ARCHIVE_S3_BUCKET: "llm-archive",
    });
    expect(full.llmGateway).toEqual({
      adminUrl: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
      adminToken: "gw-token",
    });
    expect(full.s3Archive).toEqual({
      endpoint: "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
      bucket: "llm-archive",
      accessKeyId: "s3-access",
      secretAccessKey: "s3-secret",
      region: "us-east-1",
    });
  });
});

async function createFixtureGraph() {
  const repository = new InMemoryAgentsRepository();
  const usageClient = createLlmGatewayUsageClient({
    adminUrl: "http://llm-gateway.test:7480",
    fetch: async () =>
      Response.json([
        {
          launch_id: "launch-root",
          turns: 4,
          input_tokens: 1000,
          output_tokens: 200,
          cost_usd: 0.2,
          last_seen_at: NOW.toISOString(),
          provider: "anthropic",
          model: "claude-opus-4-6",
          billing_mode: "api",
        },
        {
          session_id: "sess-child",
          turns: 2,
          input_tokens: 500,
          output_tokens: 100,
          cost_usd: 0.1,
          last_seen_at: NOW.toISOString(),
          provider: "openai",
          model: "gpt-5.4",
          billing_mode: "subscription",
        },
        {
          agent_key: "codex:grandchild",
          turns: 1,
          input_tokens: 250,
          output_tokens: 50,
          cost_usd: 0.05,
          last_seen_at: NOW.toISOString(),
          provider: "openai",
          model: "gpt-5.4",
          billing_mode: "api",
        },
      ]),
  });
  const server = createAgentsServer({
    repository,
    archive: createMemoryArchive(),
    usageClient,
    tokens: TOKENS,
    now: () => NOW,
  });
  return { repository, server };
}

async function seedChildTree(repository: InMemoryAgentsRepository) {
  await repository.registerAgent(
    {
      agent: {
        key: "codex:child",
        kind: "agent",
        name: "Child Agent",
        metadata: { parentKey: "claude-code:root", sessionId: "sess-child" },
      },
    },
    NOW,
  );
  await repository.registerAgent(
    {
      agent: {
        key: "codex:grandchild",
        kind: "agent",
        name: "Grandchild Agent",
        metadata: { parentKey: "codex:child" },
      },
    },
    NOW,
  );
}

describe("Connected graph enrichments, Base36 priorities, and content plan upsert", () => {
  it("supports Base36 terminal priorities, back-links on register/heartbeat, and enriches list/byKey/ownership", async () => {
    const { repository, server } = await createFixtureGraph();

    // Put Base36 priority BEFORE agent registers
    const putPriority = await server.app.request(
      "/v1/priorities/karpathy/t16w",
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${TOKENS.device}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ priority: "p1", title: "Base36 Terminal" }),
      },
    );
    expect(putPriority.status).toBe(200);
    expect(repository.getHerdrPriorityAgentId("karpathy", "t16w")).toBeNull();

    const root = await repository.registerAgent(
      {
        agent: {
          key: "claude-code:root",
          kind: "agent",
          name: "Root Agent",
          metadata: {
            launchId: "launch-root",
            herdrCoreId: "karpathy",
            hcTerminal: "t16w",
            hcAddress: "hc://karpathy/t16w",
          },
        },
        links: [
          { kind: "trace", ref: "tr-1" },
          { kind: "alert", ref: "al-1" },
          { kind: "delivery", ref: "del-1" },
          { kind: "artifact", ref: "art-1" },
          { kind: "plan", ref: "pl-1" },
          { kind: "forum_post", ref: "FM-1" },
          { kind: "tracker_issue", ref: "AI-1" },
          { kind: "pr", ref: "shepherdjerred/monorepo#10" },
          { kind: "incident", ref: "INC-1" },
        ],
      },
      NOW,
    );
    expect(repository.getHerdrPriorityAgentId("karpathy", "t16w")).toBe(
      root.agent.id,
    );

    await seedChildTree(repository);

    const listRes = await trpcQuery(server.app, "agents.list");
    expect(listRes.status).toBe(200);
    const list = ListAgentsOutputSchema.parse(listRes.data);
    expect(list.prioritiesByKey?.["claude-code:root"]).toBe("p1");
    expect(
      list.topLinksByKey?.["claude-code:root"]?.map((l) => l.kind),
    ).toEqual([
      "incident",
      "pr",
      "tracker_issue",
      "forum_post",
      "plan",
      "artifact",
    ]);
    expect(list.usageByKey?.["claude-code:root"]?.turns).toBe(4);
    expect(list.usageByKey?.["codex:child"]?.turns).toBe(2);

    const byKeyRes = await trpcQuery(server.app, "agents.byKey", {
      key: "claude-code:root",
    });
    expect(byKeyRes.status).toBe(200);
    const profile = AgentProfileSchema.parse(byKeyRes.data);
    expect(profile.usage?.turns).toBe(4);

    const ownershipRes = await trpcQuery(server.app, "agents.ownership", {
      key: "claude-code:root",
    });
    expect(ownershipRes.status).toBe(200);
    const ownership = AgentOwnershipOutputSchema.parse(ownershipRes.data);
    expect(ownership.usage?.turns).toBe(4);
    expect(ownership.subtreeUsage).toMatchObject({
      turns: 7,
      inputTokens: 1750,
      outputTokens: 350,
      billingMode: "mixed",
    });
    expect(ownership.subtreeUsage?.costUsd).toBeCloseTo(0.35, 6);

    const markdown = "# Inline Plan\n\nStored directly via plans.upsert.";
    const expectedSha = createHash("sha256")
      .update(markdown, "utf8")
      .digest("hex");
    const planUpsert = await trpcMutate(server.app, "plans.upsert", {
      agentKey: "claude-code:root",
      title: "Inline Plan",
      sourcePath: "/plans/inline.md",
      content: markdown,
    });
    expect(planUpsert.status).toBe(200);
    const plan = AgentPlanSchema.parse(planUpsert.data);
    expect(plan.sha256).toBe(expectedSha);
    expect(plan.bytes).toBe(Buffer.byteLength(markdown, "utf8"));
    expect(plan.s3Key).toBe(`plans/v1/claude-code-root/${expectedSha}.md`);

    const contentRes = await trpcQuery(server.app, "agents.planContent", {
      planId: plan.id,
    });
    expect(contentRes.status).toBe(200);
    expect(AgentPlanContentOutputSchema.parse(contentRes.data).content).toBe(
      markdown,
    );

    const badHashRes = await trpcMutate(server.app, "plans.upsert", {
      agentKey: "claude-code:root",
      title: "Bad Hash",
      sourcePath: "/plans/bad.md",
      content: markdown,
      sha256: "0".repeat(64),
    });
    expect(badHashRes.status).toBe(400);
  });
});

describe("Connected graph subtree usage, priority freshness, and plan key immutability", () => {
  it("scopes ownership subtree usage, preserves fresher terminal owners, and rejects custom inline s3Key", async () => {
    const { repository, server } = await createFixtureGraph();

    await repository.putHerdrPriority(
      "karpathy",
      "t16w",
      { priority: "p1", title: "Base36 Terminal" },
      NOW,
    );
    const root = await repository.registerAgent(
      {
        agent: {
          key: "claude-code:root",
          kind: "agent",
          name: "Root Agent",
          metadata: {
            launchId: "launch-root",
            herdrCoreId: "karpathy",
            hcTerminal: "t16w",
          },
        },
      },
      NOW,
    );
    await seedChildTree(repository);

    const childOwnershipRes = await trpcQuery(server.app, "agents.ownership", {
      key: "codex:child",
    });
    expect(childOwnershipRes.status).toBe(200);
    const childOwnership = AgentOwnershipOutputSchema.parse(
      childOwnershipRes.data,
    );
    expect(childOwnership.usage?.turns).toBe(2);
    expect(childOwnership.subtreeUsage?.turns).toBe(3);

    await repository.registerAgent(
      {
        agent: {
          key: "claude-code:older-ended",
          kind: "agent",
          name: "Older Ended Agent",
          metadata: { herdrCoreId: "karpathy", hcTerminal: "t16w" },
        },
        status: "ended",
        createOnly: true,
        observedAt: new Date(NOW.getTime() - 60_000).toISOString(),
      },
      NOW,
    );
    expect(repository.getHerdrPriorityAgentId("karpathy", "t16w")).toBe(
      root.agent.id,
    );

    const badKeyRes = await trpcMutate(server.app, "plans.upsert", {
      agentKey: "claude-code:root",
      title: "Arbitrary Key",
      sourcePath: "/plans/arbitrary.md",
      content: "# Inline Plan",
      s3Key: "plans/v1/other-agent/custom.md",
    });
    expect(badKeyRes.status).toBe(400);
  });
});
