import { describe, expect, it } from "vitest";
import {
  AgentOrphansOutputSchema,
  AgentOwnershipOutputSchema,
  LinksByKindOutputSchema,
  LinksByRefOutputSchema,
} from "#shared/contract.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import { createAgentsServer } from "#server/app.ts";
import { TrpcResultSchema } from "#server/trpc-result.ts";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const TOKEN = "hub-secret-token";

async function trpcQuery(
  app: ReturnType<typeof createAgentsServer>["app"],
  procedure: string,
  input: unknown,
) {
  const response = await app.request(
    `/trpc/${procedure}?input=${encodeURIComponent(JSON.stringify(input))}`,
    { headers: { Authorization: `Bearer ${TOKEN}` } },
  );
  const body = TrpcResultSchema.parse(await response.json());
  return {
    status: response.status,
    data: body.result?.data,
    error: body.error,
  };
}

describe("agents.ownership and agents.orphans", () => {
  it("uses the same not-found error as agents.byKey and returns ownership", async () => {
    const repository = new InMemoryAgentsRepository();
    await repository.registerAgent(
      {
        agent: {
          key: "claude-code:root",
          kind: "agent",
          name: "Root",
          metadata: {},
        },
        status: "idle",
      },
      NOW,
    );
    const server = createAgentsServer({
      repository,
      tokens: {
        hub: TOKEN,
        device: "device-token",
        service: "service-token",
        scheduler: "scheduler-token",
      },
      now: () => NOW,
    });

    const missingKey = { key: "claude-code:missing" };
    const [ownershipMiss, byKeyMiss] = await Promise.all([
      trpcQuery(server.app, "agents.ownership", missingKey),
      trpcQuery(server.app, "agents.byKey", missingKey),
    ]);
    expect(ownershipMiss.status).toBe(byKeyMiss.status);
    expect(ownershipMiss.error).toEqual(byKeyMiss.error);
    expect(ownershipMiss.error?.data?.code).toBe("NOT_FOUND");

    const found = await trpcQuery(server.app, "agents.ownership", {
      key: "claude-code:root",
    });
    expect(found.status).toBe(200);
    expect(AgentOwnershipOutputSchema.parse(found.data)).toMatchObject({
      agent: { key: "claude-code:root" },
      root: { key: "claude-code:root" },
      rootLive: true,
      children: [],
      worktrees: [],
      links: [],
    });

    const orphans = await trpcQuery(server.app, "agents.orphans", {
      kind: "pr",
    });
    expect(orphans.status).toBe(200);
    expect(orphans.data).toEqual({ kind: "pr", items: [] });
  });

  it("queries links.byKind, matches PR#N refs, and unifies launchId clusters in orphans", async () => {
    const repository = new InMemoryAgentsRepository();
    const launchId = "launch-shared-1";
    await repository.registerAgent(
      {
        agent: {
          key: "antigravity:uuid-session-1",
          kind: "agent",
          name: "Antigravity UUID",
          metadata: { launchId, herdrCoreId: "macbook", hcTerminal: "t17v" },
        },
        status: "stale",
        links: [
          {
            kind: "pr",
            ref: "shepherdjerred/monorepo#6749",
            role: "owner",
            title: "Media overhaul",
            status: "claimed",
          },
        ],
      },
      NOW,
    );
    await repository.registerAgent(
      {
        agent: {
          key: "antigravity:macbook-t17v",
          kind: "agent",
          name: "Antigravity Terminal",
          metadata: { launchId, herdrCoreId: "macbook", hcTerminal: "t17v" },
        },
        status: "active",
      },
      NOW,
    );
    await repository.registerAgent(
      {
        agent: {
          key: "codex:ended-session",
          kind: "agent",
          name: "Ended Codex",
          metadata: {},
        },
        status: "ended",
        links: [
          {
            kind: "pr",
            ref: "shepherdjerred/monorepo#6631",
            role: "creator",
            title: "Orphaned PR",
          },
          {
            kind: "pr",
            ref: "shepherdjerred/monorepo#6632",
            role: "owner",
            status: "released",
            title: "Released PR",
          },
        ],
      },
      NOW,
    );

    const server = createAgentsServer({
      repository,
      tokens: {
        hub: TOKEN,
        device: "device-token",
        service: "service-token",
        scheduler: "scheduler-token",
      },
      now: () => NOW,
    });

    const byKind = await trpcQuery(server.app, "links.byKind", {
      kind: "pr",
      limit: 50,
    });
    expect(byKind.status).toBe(200);
    expect(
      LinksByKindOutputSchema.parse(byKind.data).items.map((i) => i.refId),
    ).toEqual(
      expect.arrayContaining([
        "shepherdjerred/monorepo#6749",
        "shepherdjerred/monorepo#6631",
        "shepherdjerred/monorepo#6632",
      ]),
    );

    const byShortRef = await trpcQuery(server.app, "links.byRef", {
      kind: "pr",
      refId: "PR#6749",
    });
    expect(byShortRef.status).toBe(200);
    expect(
      LinksByRefOutputSchema.parse(byShortRef.data).links.map((l) => l.refId),
    ).toEqual(["shepherdjerred/monorepo#6749"]);

    const orphans = await trpcQuery(server.app, "agents.orphans", {
      kind: "pr",
    });
    expect(orphans.status).toBe(200);
    const parsedOrphans = AgentOrphansOutputSchema.parse(orphans.data);
    expect(parsedOrphans.kind).toBe("pr");
    if (parsedOrphans.kind === "pr") {
      // #6749 is covered by unified live launchId terminal; #6632 was released.
      expect(parsedOrphans.items.map((i) => i.refId)).toEqual([
        "shepherdjerred/monorepo#6631",
      ]);
    }
  });
});
