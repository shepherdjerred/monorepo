import type { AgentUsageSummary } from "#shared/contract.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import type { LlmGatewayUsageClient } from "#infrastructure/llm-gateway-usage.ts";
import { createAgentsServer } from "#server/app.ts";
import {
  COORDINATOR_KEY,
  SUBAGENT_KEY,
  seedFixtureData,
} from "#server/fixture-seed.ts";

export function createFixtureUsageClient(
  now: Date = new Date("2026-12-06T20:00:00.000Z"),
): LlmGatewayUsageClient {
  const iso = now.toISOString();
  const byKey: Readonly<Record<string, AgentUsageSummary>> = {
    [COORDINATOR_KEY]: {
      turns: 18,
      inputTokens: 124_500,
      cachedInputTokens: 82_000,
      cacheReadTokens: 82_000,
      cacheWriteTokens: 12_400,
      outputTokens: 18_200,
      reasoningTokens: 4100,
      totalTokens: 237_100,
      costUsd: 1.48,
      lastSeenAt: iso,
      billingMode: "subscription",
      providers: ["anthropic"],
      models: ["claude-opus-4-6"],
    },
    [SUBAGENT_KEY]: {
      turns: 9,
      inputTokens: 64_000,
      cachedInputTokens: 31_000,
      cacheReadTokens: 31_000,
      cacheWriteTokens: 0,
      outputTokens: 9800,
      reasoningTokens: 2600,
      totalTokens: 104_800,
      costUsd: 0.62,
      lastSeenAt: iso,
      billingMode: "api",
      providers: ["openai"],
      models: ["gpt-5.4"],
    },
  };
  return {
    resolveUsageForAgents: (agents) => {
      const result: Record<string, AgentUsageSummary> = {};
      for (const agent of agents) {
        const entry = byKey[agent.key];
        if (entry !== undefined) result[agent.key] = entry;
      }
      return Promise.resolve(result);
    },
    clearCache: () => {
      // No-op for static fixture usage.
    },
  };
}

export async function createFixtureAgentsServer(
  now: Date = new Date("2026-12-06T20:00:00.000Z"),
) {
  const repository = new InMemoryAgentsRepository();
  const { archive } = await seedFixtureData(repository, now);
  const usageClient = createFixtureUsageClient(now);
  return createAgentsServer({
    repository,
    archive,
    usageClient,
    now: () => now,
    enforceAuth: false,
  });
}
