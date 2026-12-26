import { describe, expect, it } from "vitest";
import {
  DispatchStatusResponseSchema,
  DispatchTickResultSchema,
  EnqueueDispatchResultSchema,
  ForIssueDispatchResponseSchema,
  ForIssuesDispatchResponseSchema,
  RecommendProviderResponseSchema,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import { createAgentsServer } from "#server/app.ts";
import { loadAgentsConfig } from "#server/config.ts";
import {
  TEST_TOKENS as TOKENS,
  trpcMutate,
  trpcQuery,
} from "#server/trpc-test-helpers.ts";

const T0 = new Date("2026-12-22T12:00:00.000Z");

describe("dispatch tRPC router and server config", () => {
  it("parses dispatcher environment variables with expected defaults", () => {
    const defaults = loadAgentsConfig({}, { fixtureMode: true });
    expect(defaults.dispatch.enabled).toBe(true);
    expect(defaults.dispatch.autoIntakeEnabled).toBe(false);
    expect(defaults.dispatch.workers).toEqual([]);
    expect(defaults.dispatch.tailscaleSocks5Proxy).toBeUndefined();
    expect(defaults.dispatch.trackerApiUrl).toBeUndefined();

    const configured = loadAgentsConfig(
      {
        AGENTS_DISPATCHER_ENABLED: "false",
        AGENTS_DISPATCHER_AUTO_INTAKE_ENABLED: "true",
        TAILSCALE_SOCKS5_PROXY: "127.0.0.1:1055",
        TRACKER_API_URL: "https://tracker.internal///",
        HERDR_RUNTIME_WORKERS: JSON.stringify([
          {
            id: "karpathy",
            host: "karpathy.tailnet",
            user: "jerred",
            platform: "linux",
          },
        ]),
      },
      { fixtureMode: true },
    );
    expect(configured.dispatch.enabled).toBe(false);
    expect(configured.dispatch.autoIntakeEnabled).toBe(true);
    expect(configured.dispatch.tailscaleSocks5Proxy).toBe("127.0.0.1:1055");
    expect(configured.dispatch.trackerApiUrl).toBe("https://tracker.internal");
    expect(configured.dispatch.workers).toHaveLength(1);
    expect(configured.dispatch.workers[0]?.id).toBe("karpathy");
  });

  it("enforces bearer scopes on dispatch read, mutation, and ops procedures", async () => {
    const repository = new InMemoryAgentsRepository();
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => T0,
    });

    const unauth = await trpcQuery(server.app, "dispatch.status");
    expect(unauth.status).toBe(401);

    const statusRes = await trpcQuery(
      server.app,
      "dispatch.status",
      undefined,
      TOKENS.hub,
    );
    expect(statusRes.status).toBe(200);
    expect(DispatchStatusResponseSchema.parse(statusRes.data).enabled).toBe(
      true,
    );

    const recommendRes = await trpcQuery(
      server.app,
      "dispatch.recommendProvider",
      { candidates: ["grok"] },
      TOKENS.hub,
    );
    expect(recommendRes.status).toBe(200);
    // This server has no gateway configured, so there is no usage to read.
    expect(
      RecommendProviderResponseSchema.parse(recommendRes.data).reason,
    ).toBe("usage_unavailable");

    const enqRes = await trpcMutate(
      server.app,
      "dispatch.enqueue",
      { issueIdentifier: "AI-500", issueTitle: "Via Hub" },
      TOKENS.hub,
    );
    expect(enqRes.status).toBe(200);
    const enqueued = EnqueueDispatchResultSchema.parse(enqRes.data);
    expect(enqueued.created).toBe(true);

    const forIssueRes = await trpcQuery(
      server.app,
      "dispatch.forIssue",
      { issueIdentifier: "AI-500" },
      TOKENS.hub,
    );
    expect(forIssueRes.status).toBe(200);
    expect(
      ForIssueDispatchResponseSchema.parse(forIssueRes.data).assignment?.id,
    ).toBe(enqueued.assignment.id);

    const forIssuesRes = await trpcQuery(
      server.app,
      "dispatch.forIssues",
      { issueIdentifiers: ["AI-500", "AI-999"] },
      TOKENS.hub,
    );
    expect(forIssuesRes.status).toBe(200);
    expect(
      ForIssuesDispatchResponseSchema.parse(forIssuesRes.data).byIssue["AI-500"]
        ?.id,
    ).toBe(enqueued.assignment.id);

    const hubTick = await trpcMutate(
      server.app,
      "dispatch.tick",
      {},
      TOKENS.hub,
    );
    expect(hubTick.status).toBe(403);

    const schedTick = await trpcMutate(
      server.app,
      "dispatch.tick",
      {},
      TOKENS.scheduler,
    );
    expect(schedTick.status).toBe(200);
    expect(DispatchTickResultSchema.parse(schedTick.data).skipped).toBe(false);
  });
});
