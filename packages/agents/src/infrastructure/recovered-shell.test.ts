import { expect, test } from "vitest";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";

test("a recovered root shell ends only its previously observed agent and preserves terminal priority", async () => {
  const repo = new InMemoryAgentsRepository();
  const startedAt = new Date("2026-12-06T20:00:00.000Z");
  const observedAt = new Date("2026-12-06T20:00:20.000Z");
  const freshAt = new Date("2026-12-06T20:00:21.000Z");
  const scope = { herdrCoreId: "macbook", hcTerminal: "t5" };
  const prior = {
    key: "codex:prior",
    kind: "agent" as const,
    name: "Prior session",
    metadata: scope,
  };
  const replacement = { ...prior, key: "codex:replacement" };

  await repo.registerAgent({ agent: prior, status: "active" }, startedAt);
  await repo.registerAgent({ agent: replacement, status: "active" }, startedAt);
  await repo.putHerdrPriority("macbook", "t5", { priority: "p1" }, startedAt);
  const notice = {
    entries: [],
    vanishedTerminals: [{ ...scope, recoveredAgentKey: prior.key }],
  };

  const recovered = await repo.heartbeatBatch(notice, observedAt);
  expect(recovered.endedKeys).toEqual([prior.key]);
  const replayed = await repo.heartbeatBatch(notice, observedAt);
  expect(replayed.endedKeys).toEqual([]);
  expect(await repo.findAgentByKey(replacement.key)).toMatchObject({
    status: "active",
  });
  expect(await repo.getHerdrPriority("macbook", "t5")).toMatchObject({
    ended: false,
    priority: "p1",
  });

  const heartbeat = { entries: [{ agent: prior }] };
  await repo.heartbeatBatch(heartbeat, startedAt);
  expect(await repo.findAgentByKey(prior.key)).toMatchObject({
    status: "ended",
    exitReason: "terminal_recovered_to_shell",
  });
  await repo.heartbeatBatch(heartbeat, freshAt);
  const late = await repo.heartbeatBatch(notice, observedAt);
  expect(late.endedKeys).toEqual([]);
  expect(await repo.findAgentByKey(prior.key)).toMatchObject({
    status: "active",
    exitReason: null,
  });

  const moved = {
    ...prior,
    metadata: { herdrCoreId: "karpathy", hcTerminal: "t5" },
  };
  await repo.heartbeatBatch({ entries: [{ agent: moved }] }, freshAt);
  const staleLocation = await repo.heartbeatBatch(
    notice,
    new Date("2026-12-06T20:00:40.000Z"),
  );
  expect(staleLocation.endedKeys).toEqual([]);
  expect(await repo.findAgentByKey(prior.key)).toMatchObject({
    status: "active",
    herdrCoreId: "karpathy",
  });
});
