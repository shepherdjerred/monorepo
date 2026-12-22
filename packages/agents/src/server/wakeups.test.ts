import { describe, expect, it } from "vitest";
import {
  AckWakeupOutputSchema,
  ClaimPendingWakeupsOutputSchema,
  EnqueueWakeupOutputSchema,
  ListWakeupsOutputSchema,
} from "#shared/contract.ts";
import {
  checkAgentWakeupEligibility,
  matchesWakeupHost,
} from "#domain/wakeups.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import { createAgentsServer } from "#server/app.ts";
import { trpcMutate, trpcQuery } from "#server/trpc-test-helpers.ts";

const T0 = new Date("2026-12-22T20:00:00.000Z");
const TOKENS = {
  hub: "hub-secret-token",
  device: "device-secret-token",
  service: "service-secret-token",
  scheduler: "scheduler-secret-token",
} as const;

async function seedLiveAndBlockedAgents(repository: InMemoryAgentsRepository) {
  await repository.registerAgent(
    {
      agent: {
        key: "codex:live-owner",
        kind: "agent",
        name: "Live Owner",
        metadata: {
          hostname: "karpathy.local",
          machineId: "karpathy",
          herdrCoreId: "karpathy",
          hcTerminal: "t5a",
          hcAddress: "karpathy/t5a",
        },
      },
      status: "idle",
    },
    T0,
  );
  await repository.registerAgent(
    {
      agent: {
        key: "claude-code:blocked-owner",
        kind: "agent",
        name: "Quota Exhausted Session",
        metadata: {
          hostname: "karpathy.local",
          machineId: "karpathy",
          hcTerminal: "t5b",
        },
      },
      status: "blocked",
    },
    T0,
  );
}

describe("wakeup eligibility and host matching domain rules", () => {
  const baseAgent = {
    status: "active" as const,
    terminalState: "working",
    hostname: "macbook.local",
    machineId: "macbook",
    herdrCoreId: "macbook",
    hcTerminal: "t12",
    hcAddress: "macbook/t12",
  };

  it("allows live active and idle agents with host and terminal", () => {
    expect(checkAgentWakeupEligibility(baseAgent)).toMatchObject({
      eligible: true,
      hostname: "macbook.local",
      hcTerminal: "t12",
    });
    expect(
      checkAgentWakeupEligibility({
        ...baseAgent,
        status: "idle",
        terminalState: "idle",
      }),
    ).toMatchObject({ eligible: true });
  });

  it("strictly suppresses blocked, ended, stale, or unattached agents", () => {
    expect(
      checkAgentWakeupEligibility({ ...baseAgent, status: "blocked" }),
    ).toEqual({ eligible: false, reason: "agent_blocked" });
    expect(
      checkAgentWakeupEligibility({ ...baseAgent, terminalState: "blocked" }),
    ).toEqual({ eligible: false, reason: "agent_blocked" });
    expect(
      checkAgentWakeupEligibility({ ...baseAgent, status: "ended" }),
    ).toEqual({ eligible: false, reason: "agent_not_live:ended" });
    expect(
      checkAgentWakeupEligibility({ ...baseAgent, status: "stale" }),
    ).toEqual({ eligible: false, reason: "agent_not_live:stale" });
    expect(
      checkAgentWakeupEligibility({
        ...baseAgent,
        hcTerminal: null,
        hcAddress: null,
      }),
    ).toEqual({ eligible: false, reason: "missing_host_or_terminal" });
    expect(
      checkAgentWakeupEligibility({
        ...baseAgent,
        hostname: null,
        machineId: null,
        herdrCoreId: null,
      }),
    ).toEqual({ eligible: false, reason: "missing_host_or_terminal" });
  });

  it("matches hostnames across .local suffix and machineId", () => {
    expect(
      matchesWakeupHost(
        { hostname: "macbook.local", machineId: "macbook" },
        { hostname: "macbook" },
      ),
    ).toBe(true);
    expect(
      matchesWakeupHost(
        { hostname: "karpathy", machineId: "karpathy" },
        { hostname: "macbook.local", machineId: "macbook" },
      ),
    ).toBe(false);
  });
});

describe("Agents server wakeups tRPC enqueue & safety", () => {
  it("enforces scopes, deduplicates by state tuple, and suppresses blocked owners", async () => {
    const repository = new InMemoryAgentsRepository();
    await seedLiveAndBlockedAgents(repository);
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => T0,
    });
    const headSha = "a".repeat(40);
    const baseSha = "b".repeat(40);

    const forbidden = await trpcMutate(
      server.app,
      "wakeups.enqueue",
      {
        agentKey: "codex:live-owner",
        prNumber: 6749,
        eventKind: "pr-merge-conflict",
        headSha,
        baseSha,
        message: "PR #6749 conflicts with main.",
      },
      TOKENS.hub,
    );
    expect(forbidden.status).toBe(403);

    const firstRes = await trpcMutate(
      server.app,
      "wakeups.enqueue",
      {
        agentKey: "codex:live-owner",
        prNumber: 6749,
        eventKind: "pr-merge-conflict",
        headSha,
        baseSha,
        message: "PR #6749 conflicts with main (bbbbbbb).",
        metadata: { conflictPaths: ["packages/media/src/app.ts"] },
      },
      TOKENS.scheduler,
    );
    expect(firstRes.status).toBe(200);
    const first = EnqueueWakeupOutputSchema.parse(firstRes.data);
    expect(first).toMatchObject({
      created: true,
      deduplicated: false,
      suppressed: false,
    });
    expect(first.wakeup?.status).toBe("pending");

    const dupRes = await trpcMutate(
      server.app,
      "wakeups.enqueue",
      {
        agentKey: "codex:live-owner",
        prNumber: 6749,
        eventKind: "pr-merge-conflict",
        headSha,
        baseSha,
        message: "Duplicate message ignored.",
      },
      TOKENS.scheduler,
    );
    const dup = EnqueueWakeupOutputSchema.parse(dupRes.data);
    expect(dup.created).toBe(false);
    expect(dup.deduplicated).toBe(true);
    expect(dup.wakeup?.id).toBe(first.wakeup?.id);

    const blockedRes = await trpcMutate(
      server.app,
      "wakeups.enqueue",
      {
        agentKey: "claude-code:blocked-owner",
        prNumber: 6750,
        eventKind: "pr-ready-unqueued",
        headSha,
        baseSha,
        message: "PR #6750 ready.",
      },
      TOKENS.scheduler,
    );
    const blocked = EnqueueWakeupOutputSchema.parse(blockedRes.data);
    expect(blocked).toMatchObject({
      created: true,
      suppressed: true,
      reason: "agent_blocked",
    });
    expect(blocked.wakeup?.status).toBe("suppressed");
  });
});

describe("Agents server wakeups tRPC claim & ack lifecycle", () => {
  it("claims per host, honors claim leases, retries failures, and marks delivered", async () => {
    let now = T0;
    const repository = new InMemoryAgentsRepository();
    await seedLiveAndBlockedAgents(repository);
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => now,
    });

    const enqueued = await repository.enqueueWakeup(
      {
        agentKey: "codex:live-owner",
        prNumber: 6749,
        eventKind: "pr-merge-conflict",
        headSha: "a".repeat(40),
        baseSha: "b".repeat(40),
        message: "PR #6749 conflicts with main.",
      },
      T0,
    );
    const wakeupId = enqueued.wakeup?.id;
    expect(wakeupId).toBeDefined();

    const wrongHostRes = await trpcMutate(
      server.app,
      "wakeups.claimPending",
      { hostname: "macbook.local", machineId: "macbook" },
      TOKENS.device,
    );
    expect(
      ClaimPendingWakeupsOutputSchema.parse(wrongHostRes.data).items,
    ).toHaveLength(0);

    const claimedRes = await trpcMutate(
      server.app,
      "wakeups.claimPending",
      { hostname: "karpathy", machineId: "karpathy" },
      TOKENS.device,
    );
    const claimed = ClaimPendingWakeupsOutputSchema.parse(claimedRes.data);
    expect(claimed.items.map((item) => item.id)).toEqual([wakeupId]);

    const doubleClaimRes = await trpcMutate(
      server.app,
      "wakeups.claimPending",
      { hostname: "karpathy" },
      TOKENS.device,
    );
    expect(
      ClaimPendingWakeupsOutputSchema.parse(doubleClaimRes.data).items,
    ).toHaveLength(0);

    const failRes = await trpcMutate(
      server.app,
      "wakeups.ack",
      { id: wakeupId, outcome: "failed", reason: "hc socket busy" },
      TOKENS.device,
    );
    const failed = AckWakeupOutputSchema.parse(failRes.data);
    expect(failed.wakeup.status).toBe("pending");
    expect(failed.wakeup.attemptCount).toBe(1);

    now = new Date(T0.getTime() + 5000);
    const reClaimRes = await trpcMutate(
      server.app,
      "wakeups.claimPending",
      { hostname: "karpathy" },
      TOKENS.device,
    );
    expect(
      ClaimPendingWakeupsOutputSchema.parse(reClaimRes.data).items,
    ).toHaveLength(1);

    const deliveredRes = await trpcMutate(
      server.app,
      "wakeups.ack",
      { id: wakeupId, outcome: "delivered" },
      TOKENS.device,
    );
    const delivered = AckWakeupOutputSchema.parse(deliveredRes.data);
    expect(delivered.wakeup.status).toBe("delivered");
    expect(delivered.wakeup.deliveredAt).toBe(now.toISOString());

    const listRes = await trpcQuery(
      server.app,
      "wakeups.list",
      { hostname: "karpathy" },
      TOKENS.hub,
    );
    expect(ListWakeupsOutputSchema.parse(listRes.data).items).toHaveLength(1);
  });

  it("suppresses a pending wakeup at claim time if the agent became blocked after enqueue", async () => {
    const repository = new InMemoryAgentsRepository();
    await repository.registerAgent(
      {
        agent: {
          key: "codex:flip-blocked",
          kind: "agent",
          name: "Flipping Agent",
          metadata: {
            hostname: "macbook",
            machineId: "macbook",
            hcTerminal: "t9",
          },
        },
        status: "active",
      },
      T0,
    );

    const enqueued = await repository.enqueueWakeup(
      {
        agentKey: "codex:flip-blocked",
        prNumber: 6800,
        eventKind: "merge-needs-action",
        headSha: "c".repeat(40),
        baseSha: "MB-42:a1",
        message: "Batch MB-42 needs action.",
      },
      T0,
    );
    expect(enqueued.wakeup?.status).toBe("pending");

    await repository.heartbeatBatch(
      {
        entries: [
          {
            agent: {
              key: "codex:flip-blocked",
              kind: "agent",
              name: "Flipping Agent",
              metadata: { hostname: "macbook", hcTerminal: "t9" },
            },
            status: "blocked",
            terminalState: "blocked",
          },
        ],
      },
      new Date(T0.getTime() + 10_000),
    );

    const claimed = await repository.claimPendingWakeups(
      { hostname: "macbook" },
      new Date(T0.getTime() + 15_000),
    );
    expect(claimed.items).toHaveLength(0);

    const listed = await repository.listWakeups({
      agentKey: "codex:flip-blocked",
    });
    expect(listed.items[0]?.status).toBe("suppressed");
    expect(listed.items[0]?.suppressedReason).toBe("agent_blocked");
  });
});
