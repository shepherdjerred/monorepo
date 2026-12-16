import { describe, expect, it } from "vitest";
import { AgentOwnershipOutputSchema } from "#shared/contract.ts";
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
        macbook: "macbook-token",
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
});
