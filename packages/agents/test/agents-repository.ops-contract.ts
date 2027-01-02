import type { StoreContractCase } from "@shepherdjerred/test-postgres/contract";
import { expect } from "vitest";
import type { AgentsRepository } from "#infrastructure/repository.ts";

export const agentsOpsContractCases: readonly StoreContractCase<AgentsRepository>[] =
  [
    {
      title:
        "[time] sweepStale marks only live agents older than staleAfterSeconds and preserves recent or ended agents",
      async run(h) {
        await h.store.registerAgent(
          {
            agent: { key: "codex:stale-one", kind: "agent", name: "Stale One" },
            status: "active",
          },
          h.clock.now(),
        );
        h.clock.advance(120_000);
        await h.store.registerAgent(
          {
            agent: { key: "codex:fresh-one", kind: "agent", name: "Fresh One" },
            status: "active",
          },
          h.clock.now(),
        );

        const swept = await h.store.sweepStale(60, h.clock.now());
        expect(swept.sweptCount).toBe(1);
        expect(swept.sweptKeys).toEqual(["codex:stale-one"]);
        const staleAgent = await h.store.findAgentByKey("codex:stale-one");
        const freshAgent = await h.store.findAgentByKey("codex:fresh-one");
        expect(staleAgent?.status).toBe("stale");
        expect(freshAgent?.status).toBe("active");
      },
    },
    {
      title:
        "[txn] wakeup queue and Herdr priorities enforce enqueue/claim/ack and LWW priority mutations",
      async run(h) {
        await h.store.registerAgent(
          {
            agent: {
              key: "codex:owner",
              kind: "agent",
              name: "Owner",
              metadata: {
                hostname: "karpathy.local",
                machineId: "karpathy",
                herdrCoreId: "karpathy",
                hcTerminal: "t9",
                hcAddress: "karpathy/t9",
              },
            },
            status: "idle",
          },
          h.clock.now(),
        );

        const enqueued = await h.store.enqueueWakeup(
          {
            agentKey: "codex:owner",
            prNumber: 8555,
            eventKind: "merge-needs-action",
            headSha: "a".repeat(40),
            baseSha: "b".repeat(40),
            message: "Please address feedback on PR #8555",
          },
          h.clock.now(),
        );
        expect(enqueued.created).toBe(true);
        const wakeupId = enqueued.wakeup?.id ?? "";
        const claimed = await h.store.claimPendingWakeups(
          { hostname: "karpathy.local", machineId: "karpathy", limit: 5 },
          h.clock.now(),
        );
        expect(claimed.items).toHaveLength(1);
        expect(claimed.items[0]?.id).toBe(wakeupId);

        h.clock.advance(500);
        const acked = await h.store.ackWakeup(
          { id: wakeupId, outcome: "delivered" },
          h.clock.now(),
        );
        expect(acked.wakeup.status).toBe("delivered");

        const put = await h.store.putHerdrPriority(
          "karpathy",
          "t9",
          { priority: "p0" },
          h.clock.now(),
        );
        expect(put.applied).toBe(true);
        expect(put.state.priority).toBe("p0");
        expect(await h.store.listHerdrPriorities()).toHaveLength(1);

        h.clock.advance(1000);
        const deleted = await h.store.deleteHerdrPriority(
          "karpathy",
          "t9",
          {},
          h.clock.now(),
        );
        expect(deleted.applied).toBe(true);
        expect(deleted.state.priority).toBeNull();
      },
    },
  ];
