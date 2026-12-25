import { afterEach, describe, expect, test, vi } from "vitest";
import { MAX_AUTO_DISPATCH_ATTEMPTS } from "#lib/incidents/wait.ts";
import { MAX_SWEEP_SPAWNS, sweepIncidents } from "#lib/incidents/sweep.ts";
import {
  agentActor,
  fakeSpawns,
  startTestHub,
  type TestHub,
} from "./harness.ts";

const GRACE_MS = 600_000;
const LEASE_MS = 600_000;
const SWEEPER = agentActor("sweeper");
const hubs: TestHub[] = [];

vi.setConfig({ testTimeout: 30_000 });

afterEach(async () => {
  for (const testHub of hubs.splice(0)) await testHub.hub.stop();
});

async function newHub(
  settings: Parameters<typeof startTestHub>[0] = {},
): Promise<TestHub> {
  const started = await startTestHub(settings);
  hubs.push(started);
  // The fixture Hub starts with open incidents of its own; take them all so
  // each test sees only what it declares.
  const seeded = await started.api.list({ state: "open", kind: "incident" });
  for (const incident of seeded)
    await started.api.take({
      actor: agentActor("seed-owner"),
      ref: incident.identifier,
      force: true,
    });
  return started;
}

function sweep(hub: TestHub, spawns: ReturnType<typeof fakeSpawns>) {
  const deps = hub.deps(SWEEPER, spawns.spawnerFor("sweep"));
  return sweepIncidents({ ...deps, api: hub.api, now: hub.scheduler.now });
}

describe("toolkit incident sweep", () => {
  test("spawns nothing inside the takeover grace", async () => {
    const hub = await newHub();
    await hub.declare({ systems: ["storage"] });
    const spawns = fakeSpawns();

    hub.scheduler.advance(GRACE_MS - 1000);
    const report = await sweep(hub, spawns);

    expect(spawns.calls).toHaveLength(0);
    expect(report.spawned).toEqual([]);
    expect(report.oldestUnownedSeconds).toBe(599);
  });

  test("spawns one commander per run, oldest first", async () => {
    const hub = await newHub();
    const first = await hub.declare({ systems: ["storage"] });
    hub.scheduler.advance(1000);
    const second = await hub.declare({ systems: ["cluster"] });
    hub.scheduler.advance(GRACE_MS);
    const spawns = fakeSpawns();

    expect(MAX_SWEEP_SPAWNS).toBe(1);
    const report = await sweep(hub, spawns);
    expect(report.spawned).toEqual([
      { incident: first.identifier, provider: "claude-code" },
    ]);
    expect(report.oldestUnownedSeconds).toBe(601);
    const next = await sweep(hub, spawns);
    expect(next.spawned.map((item) => item.incident)).toEqual([
      second.identifier,
    ]);
    expect(spawns.calls).toHaveLength(2);
  });

  test("concurrent sweeps spawn once: the server lease decides", async () => {
    const hub = await newHub();
    const incident = await hub.declare({ systems: ["storage"] });
    hub.scheduler.advance(GRACE_MS);
    const spawns = fakeSpawns();

    const reports = await Promise.all([
      sweep(hub, spawns),
      sweep(hub, spawns),
      sweep(hub, spawns),
    ]);

    expect(spawns.calls).toHaveLength(1);
    expect(reports.flatMap((report) => report.spawned)).toHaveLength(1);
    const detail = await hub.api.byRef(incident.identifier);
    expect(detail.command.state).toBe("dispatching");
  });

  test("leaves owned incidents and maintenance alone", async () => {
    const hub = await newHub();
    const owned = await hub.declare({ systems: ["storage"] });
    await hub.api.take({
      actor: agentActor("declarer"),
      ref: owned.identifier,
    });
    await hub.declare({
      systems: ["cluster"],
      kind: "maintenance",
      scheduledStart: "2026-11-25T12:00:00.000Z",
      scheduledEnd: "2026-11-25T14:00:00.000Z",
    });
    hub.scheduler.advance(GRACE_MS * 4);
    const spawns = fakeSpawns();

    const report = await sweep(hub, spawns);

    expect(spawns.calls).toHaveLength(0);
    expect(report.oldestUnownedSeconds).toBe(0);
  });

  test("reports a failed spawn, releases the lease, and cools down", async () => {
    const hub = await newHub();
    const incident = await hub.declare({ systems: ["storage"] });
    hub.scheduler.advance(GRACE_MS);
    const spawns = fakeSpawns([{ ok: false, error: "no herdr here" }]);

    const report = await sweep(hub, spawns);
    expect(report.spawnFailed).toEqual([
      { incident: incident.identifier, error: "no herdr here" },
    ]);
    const detail = await hub.api.byRef(incident.identifier);
    expect(detail.command.state).toBe("none");
    await sweep(hub, spawns);
    expect(spawns.calls).toHaveLength(1);
  });

  test("stops at the attempt limit and reports the incident exhausted", async () => {
    const hub = await newHub();
    const incident = await hub.declare({ systems: ["storage"] });
    hub.scheduler.advance(GRACE_MS);
    const spawns = fakeSpawns();

    for (let attempt = 0; attempt < MAX_AUTO_DISPATCH_ATTEMPTS; attempt += 1) {
      await sweep(hub, spawns);
      hub.scheduler.advance(LEASE_MS * 3);
    }
    const report = await sweep(hub, spawns);

    expect(spawns.calls).toHaveLength(MAX_AUTO_DISPATCH_ATTEMPTS);
    expect(report.exhausted).toEqual([incident.identifier]);
    expect(report.oldestUnownedSeconds).toBeGreaterThan(1800);
  });

  test("measures unowned time from the last release", async () => {
    const hub = await newHub();
    const incident = await hub.declare({ systems: ["storage"] });
    const actor = agentActor("declarer");
    await hub.api.take({ actor, ref: incident.identifier });
    hub.scheduler.advance(GRACE_MS * 10);
    const current = await hub.api.byRef(incident.identifier);
    await hub.api.handoff({
      actor,
      ref: incident.identifier,
      expectedRevision: current.revision,
      to: null,
    });
    hub.scheduler.advance(5000);

    const report = await sweep(hub, fakeSpawns());

    expect(report.oldestUnownedSeconds).toBe(5);
  });

  test("reports spawning disabled by flag without failing", async () => {
    // The fixture seed dispatches, so the flag turns off after the hub starts.
    const hub = await newHub();
    hub.hub.settings.current = {
      ...hub.hub.settings.current,
      takeoverSpawnEnabled: false,
    };
    await hub.declare({ systems: ["storage"] });
    hub.scheduler.advance(GRACE_MS);
    const spawns = fakeSpawns();

    const report = await sweep(hub, spawns);

    expect(report.spawnDisabled).toBe(true);
    expect(spawns.calls).toHaveLength(0);
  });
});
