/**
 * The `AgentsRepository` contract, run on the in-memory twin in the `ci` tier
 * (`agents-repository.memory.contract.test.ts`) and on PostgreSQL in the
 * `extended` tier (`agents-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[unique]`, `[order]`, `[txn]`,
 * `[case]`, `[page]`, `[time]`).
 */
import {
  runStoreContractCase,
  type StoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import {
  AgentNotFoundError,
  type AgentsRepository,
} from "#infrastructure/repository.ts";
import { agentsOpsContractCases } from "./agents-repository.ops-contract.ts";

type AgentsHarness = StoreHarness<AgentsRepository>;

const contractCases: readonly StoreContractCase<AgentsRepository>[] = [
  {
    title:
      "[unique] registerAgent, upsertLinks, and upsertPlan are idempotent by their natural keys",
    async run(h) {
      expect(await h.store.ping()).toBe(true);
      expect(await h.store.findAgentByKey("codex:missing")).toBeNull();

      const first = await h.store.registerAgent(
        {
          agent: {
            key: "codex:alpha",
            kind: "agent",
            name: "Alpha",
            metadata: { branch: "feat/alpha", model: "gpt-5" },
          },
          status: "active",
        },
        h.clock.now(),
      );
      expect(first.created).toBe(true);

      // createOnly does not overwrite an existing live agent
      h.clock.advance(1000);
      const skipped = await h.store.registerAgent(
        {
          agent: {
            key: "codex:alpha",
            kind: "agent",
            name: "Historical Alpha",
          },
          status: "ended",
          createOnly: true,
        },
        h.clock.now(),
      );
      expect(skipped.created).toBe(false);
      expect(skipped.agent.id).toBe(first.agent.id);
      expect(skipped.agent.status).toBe("active");
      expect(skipped.agent.name).toBe("Alpha");

      // upsertLinks deduplicates by (agentKey, kind, ref, role)
      const links1 = await h.store.upsertLinks(
        {
          agentKey: "codex:alpha",
          links: [
            { kind: "pr", ref: "8555", role: "authored" },
            { kind: "tracker_issue", ref: "AI-101" },
          ],
        },
        h.clock.now(),
      );
      expect(links1.links).toHaveLength(2);
      const links2 = await h.store.upsertLinks(
        {
          agentKey: "codex:alpha",
          links: [
            { kind: "pr", ref: "8555", role: "authored", title: "Updated" },
          ],
        },
        h.clock.now(),
      );
      expect(links2.links).toHaveLength(1);
      const byRef = await h.store.findLinksByRef({ kind: "pr", refId: "8555" });
      expect(byRef.links).toHaveLength(1);
      expect(byRef.links[0]?.title).toBe("Updated");

      // upsertPlan upserts by (agentKey, sourcePath)
      const plan1 = await h.store.upsertPlan(
        {
          agentKey: "codex:alpha",
          sourcePath: "plans/wave2.md",
          title: "Wave 2 v1",
          s3Key: "plans/alpha/wave2-v1.md",
          sha256: "a".repeat(64),
          bytes: 120,
        },
        h.clock.now(),
      );
      h.clock.advance(500);
      const plan2 = await h.store.upsertPlan(
        {
          agentKey: "codex:alpha",
          sourcePath: "plans/wave2.md",
          title: "Wave 2 v2",
          s3Key: "plans/alpha/wave2-v2.md",
          sha256: "b".repeat(64),
          bytes: 240,
        },
        h.clock.now(),
      );
      expect(plan2.id).toBe(plan1.id);
      expect(plan2.title).toBe("Wave 2 v2");
      const fetchedPlan = await h.store.findPlanByAgentAndPath(
        "codex:alpha",
        "plans/wave2.md",
      );
      expect(fetchedPlan?.id).toBe(plan1.id);
      expect(fetchedPlan?.bytes).toBe(240);
    },
  },
  {
    title:
      "[order] listAgents orders by liveness and recency, listSubtreeAgents walks parent chains, and countByStatus matches",
    async run(h) {
      await h.store.registerAgent(
        {
          agent: { key: "codex:root", kind: "agent", name: "Root" },
          status: "active",
        },
        h.clock.now(),
      );
      h.clock.advance(1000);
      await h.store.registerAgent(
        {
          agent: {
            key: "codex:child",
            kind: "agent",
            name: "Child",
            metadata: { parentKey: "codex:root" },
          },
          status: "idle",
        },
        h.clock.now(),
      );
      h.clock.advance(1000);
      await h.store.registerAgent(
        {
          agent: { key: "codex:ended", kind: "agent", name: "Ended" },
          status: "ended",
        },
        h.clock.now(),
      );

      const listed = await h.store.listAgents({ limit: 10 });
      expect(listed.total).toBe(3);
      expect(listed.items.map((a) => a.key)).toEqual([
        "codex:ended",
        "codex:child",
        "codex:root",
      ]);

      const subtree = await h.store.listSubtreeAgents("codex:root");
      expect(subtree.map((a) => a.key)).toEqual(["codex:root", "codex:child"]);

      const counts = await h.store.countByStatus();
      expect(counts).toMatchObject({
        active: 1,
        idle: 1,
        ended: 1,
        blocked: 0,
        stale: 0,
      });
    },
  },
  {
    title:
      "[txn] heartbeatBatch updates agents and endAgent transitions status or throws AgentNotFoundError",
    async run(h) {
      await expect(
        h.store.endAgent({ agentKey: "codex:ghost" }, h.clock.now()),
      ).rejects.toThrow(AgentNotFoundError);

      const batch = await h.store.heartbeatBatch(
        {
          entries: [
            {
              agent: {
                key: "codex:worker-1",
                kind: "agent",
                name: "Worker 1",
                metadata: {
                  hostname: "karpathy.local",
                  machineId: "karpathy",
                  herdrCoreId: "karpathy",
                  hcTerminal: "t1",
                },
              },
              links: [{ kind: "pr", ref: "9001" }],
            },
          ],
        },
        h.clock.now(),
      );
      expect(batch.processed).toBe(1);
      expect(batch.snapshotsRecorded).toBe(1);

      h.clock.advance(2000);
      const ended = await h.store.endAgent(
        { agentKey: "codex:worker-1" },
        h.clock.now(),
      );
      expect(ended.status).toBe("ended");
      expect(ended.endedAt).toBe(h.clock.iso());
    },
  },
  {
    title:
      "[case] searchEntities and resolveTarget match case-insensitively across names, branches, and links",
    async run(h) {
      await h.store.registerAgent(
        {
          agent: {
            key: "claude-code:billing-fix",
            kind: "agent",
            name: "Billing Migration Runner",
            metadata: {
              branch: "fix/Billing-Totals",
              herdrCoreId: "macbook",
              hcTerminal: "t7",
              hcAddress: "macbook/t7",
            },
          },
          status: "active",
        },
        h.clock.now(),
      );
      await h.store.upsertLinks(
        {
          agentKey: "claude-code:billing-fix",
          links: [{ kind: "tracker_issue", ref: "AI-404" }],
        },
        h.clock.now(),
      );

      const hits = await h.store.searchEntities({
        query: "billing",
        includeHistorical: false,
        limit: 10,
      });
      expect(hits.length).toBeGreaterThanOrEqual(1);
      expect(
        hits.some((hit) => hit.agentKey === "claude-code:billing-fix"),
      ).toBe(true);

      const resolved = await h.store.resolveTarget("claude-code:billing-fix");
      expect(resolved.agents).toHaveLength(1);
      expect(resolved.agents[0]?.key).toBe("claude-code:billing-fix");
    },
  },
  {
    title:
      "[page] listAgents paginates deterministically with limit and cursor across disjoint pages",
    async run(h) {
      for (let i = 1; i <= 5; i += 1) {
        h.clock.advance(1000);
        await h.store.registerAgent(
          {
            agent: {
              key: `codex:page-${String(i)}`,
              kind: "agent",
              name: `Page Agent ${String(i)}`,
            },
            status: "active",
          },
          h.clock.now(),
        );
      }

      const page1 = await h.store.listAgents({ limit: 2 });
      expect(page1.total).toBe(5);
      expect(page1.items).toHaveLength(2);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await h.store.listAgents({
        limit: 2,
        cursor: page1.nextCursor ?? undefined,
      });
      expect(page2.items).toHaveLength(2);
      expect(page2.nextCursor).not.toBeNull();
      const page3 = await h.store.listAgents({
        limit: 2,
        cursor: page2.nextCursor ?? undefined,
      });
      expect(page3.items).toHaveLength(1);
      expect(page3.nextCursor).toBeNull();
      const seen = [...page1.items, ...page2.items, ...page3.items].map(
        (entry) => entry.key,
      );
      expect(new Set(seen).size).toBe(5);
    },
  },
  ...agentsOpsContractCases,
];

export function describeAgentsRepositoryContract(
  label: string,
  make: () => Promise<AgentsHarness>,
): void {
  describe(`AgentsRepository contract (${label})`, () => {
    for (const contractCase of contractCases) {
      it(contractCase.title, async () => {
        await runStoreContractCase(make, contractCase.run);
      });
    }
  });
}
