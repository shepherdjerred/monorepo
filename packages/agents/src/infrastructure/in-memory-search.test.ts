import { expect, it } from "vitest";

import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";

it("searches each field on its own, for literal text", async () => {
  const repo = new InMemoryAgentsRepository();
  const now = new Date("2026-12-06T20:00:00.000Z");
  for (const [key, name] of [
    ["codex:one", "Coordinator"],
    ["codex:two", "Fix_search"],
  ] as const) {
    await repo.registerAgent(
      {
        agent: { key, kind: "agent", name, metadata: { hostname: "macbook" } },
      },
      now,
    );
  }
  const keysFor = async (query: string) => {
    const { items } = await repo.listAgents({ query });
    return items.map((item) => item.key);
  };

  expect(await keysFor("COORDINATOR")).toEqual(["codex:one"]);
  expect(await keysFor("macbook")).toHaveLength(2);
  expect(await keysFor("coordinator macbook")).toEqual([]);
  expect(await keysFor("fix_search")).toEqual(["codex:two"]);
  expect(await keysFor("fix-search")).toEqual([]);
});
