import { describe, expect, test } from "vitest";
import { AgentsRegistryError } from "@shepherdjerred/agent-identity/client";
import {
  HeartbeatBatchInputSchema,
  type HeartbeatBatchInput,
} from "@shepherdjerred/agent-identity/registry-contract";
import {
  HostVitalsSchema,
  type HostVitals,
} from "@shepherdjerred/agent-identity/schema";
import { sendHeartbeatBatchIfNeeded } from "#lib/agent/daemon/heartbeat-batch.ts";

const OBSERVED_AT = "2026-12-25T20:00:00.000Z";
const VITALS: HostVitals = {
  machineId: "karpathy",
  cpuUtilPct: 20,
  cpuCores: 16,
  memoryUsedPct: 23,
  freeMemoryMb: 100_000,
  memoryPressure: "warn",
  onBattery: false,
  observedAt: OBSERVED_AT,
};

/** The batch schema a server deployed before `memoryPressure` validates with. */
const OldServerSchema = HeartbeatBatchInputSchema.extend({
  hostVitals: HostVitalsSchema.omit({ memoryPressure: true }).optional(),
});

function badRequest(message: string, status = 400): AgentsRegistryError {
  return new AgentsRegistryError("trpc", message, {
    procedure: "agents.heartbeatBatch",
    url: "https://agents.example/trpc/agents.heartbeatBatch",
    status,
  });
}

function send(
  respond: (batch: HeartbeatBatchInput) => void,
  hostVitals: HostVitals = VITALS,
) {
  const batches: HeartbeatBatchInput[] = [];
  const outcome = sendHeartbeatBatchIfNeeded({
    client: {
      heartbeatBatch: async (batch) => {
        batches.push(batch);
        respond(batch);
        return { processed: 0, endedKeys: [], snapshotsRecorded: 0 };
      },
    },
    entries: [],
    vanishedTerminals: [],
    hostVitals,
    observedAt: OBSERVED_AT,
  });
  return { batches, outcome };
}

function actAsOldServer(batch: HeartbeatBatchInput): void {
  const parsed = OldServerSchema.safeParse(batch);
  if (!parsed.success) throw badRequest(parsed.error.message);
}

describe("heartbeat against servers of different ages", () => {
  test("a current server gets memoryPressure in one request", async () => {
    const { batches, outcome } = send((batch) => {
      HeartbeatBatchInputSchema.parse(batch);
    });
    expect(await outcome).toMatchObject({ processed: 0 });
    expect(batches.map((batch) => batch.hostVitals)).toEqual([VITALS]);
  });

  test("an old server's strict rejection is retried without memoryPressure", async () => {
    const { batches, outcome } = send(actAsOldServer);
    expect(await outcome).toMatchObject({ processed: 0 });
    expect(batches).toHaveLength(2);
    expect(batches[1]?.hostVitals).not.toHaveProperty("memoryPressure");
    expect(batches[1]?.hostVitals).toMatchObject({ memoryUsedPct: 23 });
  });

  test("a rejection for any other reason is not retried", async () => {
    const invalid = send(actAsOldServer, { ...VITALS, cpuUtilPct: 900 });
    await expect(invalid.outcome).rejects.toThrow(/cpuUtilPct/u);
    expect(invalid.batches).toHaveLength(1);

    for (const error of [
      badRequest("upstream unavailable", 503),
      badRequest("not json"),
      new Error("offline"),
    ]) {
      const other = send(() => {
        throw error;
      });
      await expect(other.outcome).rejects.toBe(error);
      expect(other.batches).toHaveLength(1);
    }
  });
});
