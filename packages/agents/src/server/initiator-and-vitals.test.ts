import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ListAgentsOutputSchema,
  WorkerVitalsRecordSchema,
} from "#shared/contract.ts";
import { buildWorkerVitalsRecord } from "#infrastructure/vitals/in-memory.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import { createAgentsServer } from "#server/app.ts";
import { seedFixtureData } from "#server/fixture-seed.ts";
import {
  TEST_TOKENS as TOKENS,
  trpcMutate,
  trpcQuery,
} from "#server/trpc-test-helpers.ts";

const T0 = new Date("2026-12-22T20:00:00.000Z");
const T1 = new Date("2026-12-22T20:05:00.000Z");
const T2 = new Date("2026-12-22T20:10:00.000Z");

describe("Agent initiator persistence, filtering, and promotion", () => {
  it("defaults initiator to human, persists machine, preserves across partial updates, and promotes machine to human", async () => {
    const repository = new InMemoryAgentsRepository();

    const defaultHuman = await repository.registerAgent(
      {
        agent: {
          key: "claude-code:human-default",
          kind: "agent",
          name: "Human Default",
          metadata: {},
        },
      },
      T0,
    );
    expect(defaultHuman.agent.initiator).toBe("human");

    const machine = await repository.registerAgent(
      {
        agent: {
          key: "codex:machine-worker",
          kind: "agent",
          name: "Machine Worker",
          metadata: {
            herdrInitiator: "machine",
            herdrOriginInitiator: "machine",
            herdrIssue: "AI-999",
          },
        },
      },
      T0,
    );
    expect(machine.agent.initiator).toBe("machine");

    // Partial heartbeat without herdrInitiator preserves existing "machine" initiator
    await repository.heartbeatBatch(
      {
        entries: [
          {
            agent: {
              key: "codex:machine-worker",
              kind: "agent",
              name: "Machine Worker",
              metadata: { model: "gpt-5.4" },
            },
          },
        ],
      },
      T1,
    );
    const afterPartial = await repository.findAgentByKey(
      "codex:machine-worker",
    );
    expect(afterPartial?.initiator).toBe("machine");

    const machineOnly = await repository.listAgents({
      initiator: "machine",
      limit: 50,
    });
    expect(machineOnly.items.map((item) => item.key)).toEqual([
      "codex:machine-worker",
    ]);
    expect(machineOnly.total).toBe(1);

    const humanOnly = await repository.listAgents({
      initiator: "human",
      limit: 50,
    });
    expect(humanOnly.items.map((item) => item.key)).toEqual([
      "claude-code:human-default",
    ]);
    expect(humanOnly.total).toBe(1);

    // Setting herdrInitiator: "human" promotes "machine" session to "human"
    await repository.heartbeatBatch(
      {
        entries: [
          {
            agent: {
              key: "codex:machine-worker",
              kind: "agent",
              name: "Machine Worker",
              metadata: { herdrInitiator: "human" },
            },
          },
        ],
      },
      T2,
    );
    const promoted = await repository.findAgentByKey("codex:machine-worker");
    expect(promoted?.initiator).toBe("human");

    const afterPromotionMachine = await repository.listAgents({
      initiator: "machine",
      limit: 50,
    });
    expect(afterPromotionMachine.items).toHaveLength(0);

    const afterPromotionHuman = await repository.listAgents({
      initiator: "human",
      limit: 50,
    });
    expect(afterPromotionHuman.total).toBe(2);
  });

  it("supports initiator filtering on tRPC agents.list", async () => {
    const repository = new InMemoryAgentsRepository();
    await seedFixtureData(repository, T0);
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => T0,
    });

    const machineRes = await trpcQuery(
      server.app,
      "agents.list",
      { initiator: "machine" },
      TOKENS.hub,
    );
    expect(machineRes.status).toBe(200);
    const machineList = ListAgentsOutputSchema.parse(machineRes.data);
    expect(machineList.items.length).toBeGreaterThanOrEqual(1);
    expect(
      machineList.items.every((item) => item.initiator === "machine"),
    ).toBe(true);

    const humanRes = await trpcQuery(
      server.app,
      "agents.list",
      { initiator: "human" },
      TOKENS.hub,
    );
    expect(humanRes.status).toBe(200);
    const humanList = ListAgentsOutputSchema.parse(humanRes.data);
    expect(humanList.items.length).toBeGreaterThanOrEqual(1);
    expect(humanList.items.every((item) => item.initiator === "human")).toBe(
      true,
    );
  });
});

describe("WorkerVitals upsert and query", () => {
  it("preserves lastDispatchedAt and optional fields on vitals update", () => {
    const initial = buildWorkerVitalsRecord(
      {
        machineId: "karpathy-linux",
        hostname: "karpathy",
        platform: "linux",
        cpuUtilPct: 22.5,
        cpuCores: 16,
        memoryUsedPct: 40,
        freeMemoryMb: 38_000,
        memoryPressure: "critical",
        onBattery: false,
        observedAt: T0.toISOString(),
      },
      undefined,
      T0,
    );
    expect(initial.lastDispatchedAt).toBeNull();
    expect(initial.memoryPressure).toBe("critical");

    const withDispatch = {
      ...initial,
      lastDispatchedAt: T0.toISOString(),
    };
    const updated = buildWorkerVitalsRecord(
      {
        machineId: "karpathy-linux",
        cpuUtilPct: 68,
        cpuCores: 16,
        memoryUsedPct: 55.5,
        freeMemoryMb: 28_000,
        observedAt: T1.toISOString(),
      },
      withDispatch,
      T1,
    );
    expect(updated.hostname).toBe("karpathy");
    expect(updated.platform).toBe("linux");
    expect(updated.onBattery).toBe(false);
    // An old reporter omits pressure; the last reading must not linger.
    expect(updated.memoryPressure).toBeNull();
    expect(updated.cpuUtilPct).toBe(68);
    expect(updated.lastDispatchedAt).toBe(T0.toISOString());
    expect(updated.observedAt).toBe(T1.toISOString());
    expect(updated.updatedAt).toBe(T1.toISOString());
  });

  it("upserts hostVitals via agents.heartbeatBatch and exposes agents.workerVitals with auth", async () => {
    const repository = new InMemoryAgentsRepository();
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => T0,
    });

    const unauthRes = await trpcQuery(server.app, "agents.workerVitals");
    expect(unauthRes.status).toBe(401);

    const batch1 = await trpcMutate(
      server.app,
      "agents.heartbeatBatch",
      {
        entries: [],
        hostVitals: {
          machineId: "karpathy-linux",
          hostname: "karpathy",
          platform: "linux",
          cpuUtilPct: 25,
          cpuCores: 16,
          memoryUsedPct: 45,
          freeMemoryMb: 32_768,
          onBattery: false,
          observedAt: T0.toISOString(),
        },
        observedAt: T0.toISOString(),
      },
      TOKENS.device,
    );
    expect(batch1.status).toBe(200);

    const batch2 = await trpcMutate(
      server.app,
      "agents.heartbeatBatch",
      {
        entries: [],
        hostVitals: {
          machineId: "macbook-pro-m4",
          hostname: "macbook",
          platform: "darwin",
          cpuUtilPct: 14.5,
          cpuCores: 14,
          memoryUsedPct: 62,
          freeMemoryMb: 16_384,
          memoryPressure: "warn",
          onBattery: true,
          observedAt: T1.toISOString(),
        },
        observedAt: T1.toISOString(),
      },
      TOKENS.device,
    );
    expect(batch2.status).toBe(200);

    // Update karpathy-linux with newer stats
    const batch3 = await trpcMutate(
      server.app,
      "agents.heartbeatBatch",
      {
        entries: [],
        hostVitals: {
          machineId: "karpathy-linux",
          cpuUtilPct: 72.5,
          cpuCores: 16,
          memoryUsedPct: 58,
          freeMemoryMb: 24_576,
          observedAt: T2.toISOString(),
        },
        observedAt: T2.toISOString(),
      },
      TOKENS.device,
    );
    expect(batch3.status).toBe(200);

    const vitalsRes = await trpcQuery(
      server.app,
      "agents.workerVitals",
      undefined,
      TOKENS.hub,
    );
    expect(vitalsRes.status).toBe(200);
    const vitals = z.array(WorkerVitalsRecordSchema).parse(vitalsRes.data);
    expect(vitals).toHaveLength(2);
    expect(vitals[0]).toMatchObject({
      machineId: "karpathy-linux",
      hostname: "karpathy",
      platform: "linux",
      cpuUtilPct: 72.5,
      freeMemoryMb: 24_576,
      memoryPressure: null,
      onBattery: false,
      observedAt: T2.toISOString(),
    });
    expect(vitals[1]).toMatchObject({
      machineId: "macbook-pro-m4",
      hostname: "macbook",
      platform: "darwin",
      memoryPressure: "warn",
      onBattery: true,
      observedAt: T1.toISOString(),
    });
  });

  it("seeds sample WorkerVitals in seedFixtureData", async () => {
    const repository = new InMemoryAgentsRepository();
    await seedFixtureData(repository, T0);
    const vitals = await repository.listWorkerVitals();
    expect(vitals.length).toBeGreaterThanOrEqual(2);
    expect(vitals.map((v) => v.machineId)).toContain("karpathy-linux");
    expect(vitals.map((v) => v.machineId)).toContain("macbook-pro-m4");
  });
});
