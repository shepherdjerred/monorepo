import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type {
  ActorInput,
  IncidentEvent,
} from "@shepherdjerred/incidents/contract";
import type { IncidentStream } from "#lib/incidents/stream.ts";
import {
  DISPATCH_RETRY_BASE_MS,
  dispatchGate,
  MAX_AUTO_DISPATCH_ATTEMPTS,
  waitForIncident,
  type WaitResult,
} from "#lib/incidents/wait.ts";
import {
  agentActor,
  fakeSpawns,
  REPO,
  startTestHub,
  type TestHub,
} from "./harness.ts";

const GRACE_MS = 600_000;
const hubs: TestHub[] = [];
const aborts: AbortController[] = [];
const waiters: Promise<WaitResult>[] = [];

afterEach(async () => {
  for (const controller of aborts.splice(0)) controller.abort();
  await Promise.allSettled(waiters.splice(0));
  for (const testHub of hubs.splice(0)) await testHub.hub.stop();
});

async function newHub(
  settings: Parameters<typeof startTestHub>[0] = {},
  serverLagMs = 0,
): Promise<TestHub> {
  const started = await startTestHub(settings, serverLagMs);
  hubs.push(started);
  return started;
}

const settle = { timeout: 5000, interval: 10 };

// Every test starts a real in-process hub and polls with `settle`, so the test
// budget must outlast one full settle window plus hub start-up on a loaded pod;
// the default 5s test timeout equals `settle` and fires before it can report.
vi.setConfig({ testTimeout: 30_000 });

const gateEvent = (
  type: IncidentEvent["type"],
  createdAt: string,
  data: Record<string, unknown> | null = null,
): IncidentEvent => ({
  id: `${type}-${createdAt}`,
  seq: 1,
  type,
  actor: null,
  body: null,
  data,
  createdAt,
});
const gateIso = (ms: number) => new Date(ms).toISOString();

async function timelineOf(hub: TestHub, ref: string) {
  const detail = await hub.api.byRef(ref);
  return detail.timeline;
}

async function commandStateOf(hub: TestHub, ref: string) {
  const detail = await hub.api.byRef(ref);
  return detail.command.state;
}

async function affectedKeys(hub: TestHub, ref: string): Promise<string[]> {
  const detail = await hub.api.byRef(ref);
  return detail.affected.map((entry) => entry.actor.key);
}

async function waitForRedispatch(
  hub: TestHub,
  id: string,
  spawns: ReturnType<typeof fakeSpawns>,
  leaseMs: number,
): Promise<void> {
  await vi.waitFor(async () => {
    expect(await commandStateOf(hub, id)).toBe("dispatching");
    expect(hub.scheduler.pending()).toBeGreaterThanOrEqual(2);
  }, settle);
  hub.scheduler.advance(leaseMs);
  await vi.waitFor(() => {
    expect(
      hub.logs.some((line) => line.includes("auto-dispatch cooling down")),
    ).toBe(true);
  }, settle);
  expect(spawns.calls).toHaveLength(1);
  hub.scheduler.advance(DISPATCH_RETRY_BASE_MS);
  await vi.waitFor(() => {
    expect(spawns.calls).toHaveLength(2);
  }, settle);
}

function startWaiter(
  hub: TestHub,
  actor: ActorInput,
  spawner: Parameters<TestHub["deps"]>[1],
  options: { ref: string; spawn?: boolean; timeoutMs?: number },
): Promise<WaitResult> {
  const controller = new AbortController();
  aborts.push(controller);
  const waiting = waitForIncident(hub.deps(actor, spawner), {
    ref: options.ref,
    spawn: options.spawn ?? true,
    timeoutMs: options.timeoutMs,
    signal: controller.signal,
  });
  waiters.push(waiting);
  return waiting;
}

describe("toolkit incident wait", () => {
  test("a suspect is told to take it and never joins or waits", async () => {
    const hub = await newHub();
    const incident = await hub.declare({
      systems: ["storage"],
      suspect: { sessionId: "session_01Suspect" },
    });
    const suspect = agentActor("suspect", { sessionId: "session_01Suspect" });
    const spawns = fakeSpawns();

    const outcome = await startWaiter(hub, suspect, spawns.spawnerFor("s"), {
      ref: incident.identifier,
    });

    expect(outcome).toMatchObject({
      outcome: "suspect",
      incident: { identifier: incident.identifier },
      dispatches: [],
    });
    await expect(affectedKeys(hub, incident.identifier)).resolves.toEqual([]);
    expect(spawns.calls).toEqual([]);
  });

  test("an already-resolved incident and an unknown system both exit at once", async () => {
    const hub = await newHub();
    const waiter = agentActor("a");
    const spawns = fakeSpawns();
    const resolved = await hub.api.list({ state: "resolved" });
    const target = resolved[0];
    if (target === undefined)
      throw new Error("fixture has a resolved incident");

    await expect(
      startWaiter(hub, waiter, spawns.spawnerFor("a"), {
        ref: target.identifier,
      }),
    ).resolves.toMatchObject({ outcome: "resolved" });
    await expect(
      waitForIncident(hub.deps(waiter, spawns.spawnerFor("a")), {
        system: "network",
        spawn: true,
      }),
    ).resolves.toEqual({
      outcome: "nothing-open",
      system: "network",
      dispatches: [],
    });
  });

  test("joins as affected and exits 0 when the commander resolves", async () => {
    const hub = await newHub();
    const incident = await hub.declare({
      systems: ["storage"],
      takeCommand: true,
    });
    const waiter = agentActor("a");
    const spawns = fakeSpawns();

    const waiting = startWaiter(hub, waiter, spawns.spawnerFor("a"), {
      ref: incident.identifier,
    });
    await vi.waitFor(async () => {
      await expect(affectedKeys(hub, incident.identifier)).resolves.toEqual([
        waiter.key,
      ]);
    }, settle);
    const current = await hub.api.byRef(incident.identifier);
    await hub.api.resolve({
      actor: {
        key: "claude-code:declarer",
        kind: "agent",
        name: "claude-code",
        metadata: { branch: "declarer-branch" },
      },
      ref: incident.identifier,
      expectedRevision: current.revision,
      note: "Pool remounted read-write; a probe write succeeded.",
    });

    await expect(waiting).resolves.toMatchObject({
      outcome: "resolved",
      incident: { identifier: incident.identifier, status: "resolved" },
      dispatches: [],
    });
    expect(spawns.calls).toEqual([]);
  });
});

describe("toolkit incident wait takeover", () => {
  test("two waiters on one server: exactly one spawns a commander, the other keeps waiting", async () => {
    const hub = await newHub();
    const incident = await hub.declare({
      systems: ["storage"],
      links: [
        { kind: "pr", ref: "5150", url: "https://github.com/o/r/pull/5150" },
      ],
    });
    const id = incident.identifier;
    const [a, b] = [agentActor("a"), agentActor("b")];
    const spawns = fakeSpawns();
    const waitA = startWaiter(hub, a, spawns.spawnerFor("a"), { ref: id });
    const waitB = startWaiter(hub, b, spawns.spawnerFor("b"), { ref: id });
    await vi.waitFor(async () => {
      const keys = await affectedKeys(hub, id);
      expect(keys.toSorted()).toEqual([a.key, b.key]);
      expect(hub.scheduler.pending()).toBeGreaterThanOrEqual(2);
    }, settle);
    expect(spawns.calls).toEqual([]);

    hub.scheduler.advance(GRACE_MS);
    await vi.waitFor(async () => {
      expect(spawns.calls).toHaveLength(1);
      const timeline = await timelineOf(hub, id);
      expect(
        timeline.some(
          (event) =>
            event.body?.startsWith("Spawned a commander session") === true,
        ),
      ).toBe(true);
    }, settle);
    // The losing waiter learns of the in-flight dispatch one of two ways: its own
    // grace timer fires and the take is refused ("Another waiter is dispatching"),
    // or it observes the `dispatching` state through the change stream first and
    // silently re-arms to the lease deadline. Both are correct, so the log line
    // is not an invariant. What must hold is that neither waiter has ended and no
    // second commander was spawned.
    const stillWaiting = Symbol("still-waiting");
    expect(await Promise.race([waitA, waitB, stillWaiting])).toBe(stillWaiting);
    expect(spawns.calls).toHaveLength(1);

    const [call] = spawns.calls;
    if (call === undefined) throw new Error("one spawn");
    expect(call.request).toMatchObject({
      branch: `incident/${id.toLowerCase()}`,
      title: `${id}: Storage is read-only`,
      provider: "claude-code",
      machine: null,
      repoMain: REPO.repoMain,
      repoTop: REPO.repoTop,
      root: REPO.root,
      safe: false,
      sendMessage: true,
      argv: null,
      tab: `${id} commander`,
    });
    expect(call.request.message).toContain(
      `You are the incident commander for ${id}: Storage is read-only.`,
    );
    const token = hub.tokenOf(call);
    expect(token.length).toBeGreaterThanOrEqual(16);
    expect(call.request.message).toContain(
      `toolkit incident claim ${id} --dispatch-handle ${call.handle} --hub-url ${hub.hub.url}`,
    );
    expect(call.request.message).toContain(
      `pass --hub-url ${hub.hub.url} to every toolkit incident command`,
    );
    // The message reaches downstream argv, so it must not carry the token.
    expect(JSON.stringify(call.request)).not.toContain(token);
    expect(call.request.message).toContain("load the incident-response skill");
    expect(call.request.message).toContain("toolkit incident update");
    expect(call.request.message).toContain("https://github.com/o/r/pull/5150");
    const detail = await hub.api.byRef(id);
    expect(detail.command.state).toBe("dispatching");
    expect(JSON.stringify(detail)).not.toContain(token);
    expect(hub.logs.join("\n")).not.toContain(token);

    // The spawned session redeems the token; then resolves with evidence.
    const commander = agentActor("commander");
    await hub.api.claimDispatch({
      actor: commander,
      ref: id,
      dispatchToken: token,
    });
    const owned = await hub.api.byRef(id);
    expect(owned.command.commander?.key).toBe(commander.key);
    await hub.api.resolve({
      actor: commander,
      ref: id,
      expectedRevision: owned.revision,
      note: "Writes succeed again.",
    });
    const [resultA, resultB] = await Promise.all([waitA, waitB]);
    expect([resultA.outcome, resultB.outcome]).toEqual([
      "resolved",
      "resolved",
    ]);
    expect(resultA.dispatches.length + resultB.dispatches.length).toBe(1);
    expect(JSON.stringify([resultA, resultB])).not.toContain(token);
  });

  test("a failed spawn releases the lease and another waiter dispatches", async () => {
    const hub = await newHub();
    const incident = await hub.declare({ systems: ["storage"] });
    const id = incident.identifier;
    const spawns = fakeSpawns([
      { ok: false, error: "herdr-app is not running" },
    ]);
    const [a, b] = [agentActor("a"), agentActor("b")];
    const waitA = startWaiter(hub, a, spawns.spawnerFor("a"), { ref: id });
    const waitB = startWaiter(hub, b, spawns.spawnerFor("b"), { ref: id });
    await vi.waitFor(async () => {
      expect(await affectedKeys(hub, id)).toHaveLength(2);
      expect(hub.scheduler.pending()).toBeGreaterThanOrEqual(2);
    }, settle);

    hub.scheduler.advance(GRACE_MS);
    await vi.waitFor(async () => {
      expect(spawns.calls).toHaveLength(1);
      expect(await commandStateOf(hub, id)).toBe("none");
    }, settle);
    // The failure released the lease, but auto-dispatch cools down instead
    // of every waiter racing to respawn on the release frame.
    await vi.waitFor(() => {
      expect(
        hub.logs.some((line) => line.includes("auto-dispatch cooling down")),
      ).toBe(true);
    }, settle);
    expect(spawns.calls).toHaveLength(1);

    hub.scheduler.advance(DISPATCH_RETRY_BASE_MS);
    await vi.waitFor(async () => {
      expect(spawns.calls).toHaveLength(2);
      expect(await commandStateOf(hub, id)).toBe("dispatching");
    }, settle);
    const [failed, retried] = spawns.calls;
    expect(failed?.waiter).not.toBe(retried?.waiter);
    expect(failed?.handle).not.toBe(retried?.handle);
    // The failed spawn's token was discarded with its lease.
    expect(hub.tokens.has(failed?.handle ?? "")).toBe(false);
    const timeline = await timelineOf(hub, id);
    expect(timeline.find((event) => event.type === "released")?.body).toBe(
      "Spawn failed: herdr-app is not running",
    );

    const commander = agentActor("commander");
    await hub.api.claimDispatch({
      actor: commander,
      ref: id,
      dispatchToken: hub.tokenOf(retried),
    });
    const owned = await hub.api.byRef(id);
    await hub.api.resolve({
      actor: commander,
      ref: id,
      expectedRevision: owned.revision,
      note: "Fixed.",
    });
    const results = await Promise.all([waitA, waitB]);
    expect(
      results
        .flatMap((item) => item.dispatches)
        .map((item) => item.outcome)
        .toSorted(),
    ).toEqual(["spawn-failed", "spawned"]);
  });

  test("a lapsed lease lets a waiter dispatch again", async () => {
    const hub = await newHub({ dispatchLeaseSeconds: 300 });
    const incident = await hub.declare({ systems: ["storage"] });
    const id = incident.identifier;
    const spawns = fakeSpawns();
    const waiter = agentActor("a");
    const waiting = startWaiter(hub, waiter, spawns.spawnerFor("a"), {
      ref: id,
      timeoutMs: 3_600_000,
    });
    await vi.waitFor(async () => {
      expect(await affectedKeys(hub, id)).toHaveLength(1);
    }, settle);

    hub.scheduler.advance(GRACE_MS);
    await vi.waitFor(() => {
      expect(spawns.calls).toHaveLength(1);
    }, settle);
    // Nobody claims. The lease lapses without a frame; the waiter's timer notices.
    await waitForRedispatch(hub, id, spawns, 300_000);
    expect(hub.tokenOf(spawns.calls[0])).not.toBe(hub.tokenOf(spawns.calls[1]));
    const timeline = await timelineOf(hub, id);
    expect(timeline.map((event) => event.type)).toContain("dispatch-expired");

    hub.scheduler.advance(3_600_000);
    await expect(waiting).resolves.toMatchObject({ outcome: "timeout" });
  });
});

describe("toolkit incident wait dispatch budget", () => {
  test("repeated failed spawns exhaust the auto-dispatch budget and stop", async () => {
    const hub = await newHub();
    const incident = await hub.declare({ systems: ["storage"] });
    const id = incident.identifier;
    const spawns = fakeSpawns(
      Array.from({ length: 6 }, () => ({
        ok: false,
        error: "herdr-app is not running",
      })),
    );
    // Each waiter whose own spawn fails leaves later dispatches to others,
    // so the budget is spent across four independent waiters.
    const budgetWaiters = ["a", "b", "c", "d"].map((name) =>
      startWaiter(hub, agentActor(name), spawns.spawnerFor(name), {
        ref: id,
        timeoutMs: 7_200_000,
      }),
    );
    await vi.waitFor(async () => {
      expect(await affectedKeys(hub, id)).toHaveLength(4);
    }, settle);

    hub.scheduler.advance(GRACE_MS);
    await vi.waitFor(() => {
      expect(spawns.calls).toHaveLength(1);
      // The spawn is recorded before its failure releases the lease. Advance
      // only after a waiter observes the release and arms the cooldown timer.
      expect(
        hub.logs.some((line) => line.includes("cooling down after 1")),
      ).toBe(true);
    }, settle);
    hub.scheduler.advance(DISPATCH_RETRY_BASE_MS);
    await vi.waitFor(() => {
      expect(spawns.calls).toHaveLength(2);
    }, settle);
    await vi.waitFor(() => {
      expect(
        hub.logs.some((line) => line.includes("cooling down after 2")),
      ).toBe(true);
    }, settle);
    hub.scheduler.advance(DISPATCH_RETRY_BASE_MS * 2);
    await vi.waitFor(() => {
      expect(spawns.calls).toHaveLength(MAX_AUTO_DISPATCH_ATTEMPTS);
    }, settle);
    await vi.waitFor(() => {
      expect(
        hub.logs.some((line) => line.includes("auto-dispatch stopped")),
      ).toBe(true);
    }, settle);

    // No fourth session is spawned, however long the incident stays open.
    hub.scheduler.advance(DISPATCH_RETRY_BASE_MS * 16);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(spawns.calls).toHaveLength(MAX_AUTO_DISPATCH_ATTEMPTS);
    expect(new Set(spawns.calls.map((call) => call.waiter)).size).toBe(
      MAX_AUTO_DISPATCH_ATTEMPTS,
    );

    hub.scheduler.advance(7_200_000);
    await expect(Promise.all(budgetWaiters)).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ outcome: "timeout" })]),
    );
  }, 15_000);
});

describe("dispatchGate", () => {
  const at = gateEvent;
  const iso = gateIso;
  const t0 = Date.parse("2026-11-25T12:00:00.000Z");

  test("no dispatches yet is ready; a claim resets the budget", () => {
    expect(dispatchGate([], t0)).toEqual({ kind: "ready", attempts: 0 });
    const timeline = [
      at("dispatched", iso(t0)),
      at("dispatch-expired", iso(t0 + 600_000)),
      at("dispatched", iso(t0 + 660_000)),
      at("claimed", iso(t0 + 700_000)),
    ];
    expect(dispatchGate(timeline, t0 + 700_000)).toEqual({
      kind: "ready",
      attempts: 0,
    });
  });

  test("an unclaimed dispatch cools down with doubling backoff", () => {
    const failed = [
      at("dispatched", iso(t0)),
      at("released", iso(t0 + 1000), { dispatch: true }),
    ];
    expect(dispatchGate(failed, t0 + 1000)).toEqual({
      kind: "cooldown",
      attempts: 1,
      nextAttemptAt: t0 + 1000 + DISPATCH_RETRY_BASE_MS,
    });
    expect(dispatchGate(failed, t0 + 1000 + DISPATCH_RETRY_BASE_MS)).toEqual({
      kind: "ready",
      attempts: 1,
    });
    // A commander release (no dispatch flag) does not end a dispatch.
    const commanderRelease = [
      at("dispatched", iso(t0)),
      at("released", iso(t0 + 1000)),
    ];
    expect(dispatchGate(commanderRelease, t0 + 1000)).toEqual({
      kind: "ready",
      attempts: 1,
    });
  });

  test("cools down after a lease expires before its expiry event is persisted", () => {
    const deadline = t0 + 600_000;
    const timeline = [
      at("dispatched", iso(t0), { leaseExpiresAt: iso(deadline) }),
    ];
    expect(dispatchGate(timeline, deadline)).toEqual({
      kind: "cooldown",
      attempts: 1,
      nextAttemptAt: deadline + DISPATCH_RETRY_BASE_MS,
    });
  });

  test("the budget is exhausted at the attempt cap", () => {
    const timeline = Array.from(
      { length: MAX_AUTO_DISPATCH_ATTEMPTS },
      (_, i) => [
        at("dispatched", iso(t0 + i * 900_000)),
        at("dispatch-expired", iso(t0 + i * 900_000 + 600_000)),
      ],
    ).flat();
    expect(dispatchGate(timeline, t0 + 10_000_000)).toEqual({
      kind: "exhausted",
      attempts: MAX_AUTO_DISPATCH_ATTEMPTS,
    });
  });
});

describe("toolkit incident wait auto dispatch", () => {
  test("auto provider resolves via Brim ranking and re-dispatch suffixes colliding worktree branches", async () => {
    const hub = await newHub({
      dispatchLeaseSeconds: 300,
      takeoverProvider: "auto",
    });
    const incident = await hub.declare({ systems: ["storage"] });
    const id = incident.identifier;
    const occupiedPaths = new Set<string>();
    const providers = ["codex", "antigravity"];
    const spawns = fakeSpawns();
    const waiter = agentActor("a");
    const baseDeps = hub.deps(waiter, spawns.spawnerFor("a"));
    const controller = new AbortController();
    aborts.push(controller);
    const waiting = waitForIncident(
      {
        ...baseDeps,
        resolveAutoProvider: () =>
          Promise.resolve({
            provider: providers.shift() ?? "antigravity",
            note: "test",
          }),
        worktreeCheck: {
          pathExists: (worktreePath) => occupiedPaths.has(worktreePath),
          branchExists: () => false,
        },
        spawner: async (request) => {
          const outcome = await baseDeps.spawner(request);
          if (outcome.ok) {
            occupiedPaths.add(
              path.join(
                request.root,
                request.branch.replaceAll(/[^\w.-]+/g, "-"),
              ),
            );
          }
          return outcome;
        },
      },
      {
        ref: id,
        spawn: true,
        timeoutMs: 3_600_000,
        signal: controller.signal,
      },
    );
    waiters.push(waiting);
    await vi.waitFor(async () => {
      expect(await affectedKeys(hub, id)).toHaveLength(1);
    }, settle);

    hub.scheduler.advance(GRACE_MS);
    await vi.waitFor(() => {
      expect(spawns.calls).toHaveLength(1);
    }, settle);
    expect(spawns.calls[0]?.request).toMatchObject({
      provider: "codex",
      branch: `incident/${id.toLowerCase()}`,
    });

    // Lease lapses while first worktree remains on disk -> re-dispatch uses -2 and next ranked provider.
    await waitForRedispatch(hub, id, spawns, 300_000);
    expect(spawns.calls[1]?.request).toMatchObject({
      provider: "antigravity",
      branch: `incident/${id.toLowerCase()}-2`,
    });
    // The waiter records "provider auto -> X" after its spawner returns, so the
    // timeline can trail the spawn call that waitForRedispatch observed.
    await vi.waitFor(async () => {
      const timeline = await timelineOf(hub, id);
      expect(
        timeline.some((event) =>
          event.body?.includes("provider auto -> codex"),
        ),
      ).toBe(true);
      expect(
        timeline.some((event) =>
          event.body?.includes("provider auto -> antigravity"),
        ),
      ).toBe(true);
    }, settle);

    hub.scheduler.advance(3_600_000);
    await expect(waiting).resolves.toMatchObject({ outcome: "timeout" });
  });
});

describe("toolkit incident wait clock skew and cancellation", () => {
  test("a waiter whose clock runs ahead of Hub backs off instead of spinning on a lapsed lease", async () => {
    const lagMs = 60_000;
    const hub = await newHub(
      { dispatchLeaseSeconds: 300, takeoverGraceSeconds: 60 },
      lagMs,
    );
    const incident = await hub.declare({ systems: ["storage"] });
    const id = incident.identifier;
    const lease = await hub.api.take({
      actor: agentActor("other-dispatcher"),
      ref: id,
      dispatch: true,
      force: true,
    });
    if (lease.outcome !== "dispatching") throw new Error("lease");
    const checks = { count: 0 };
    const spawns = fakeSpawns();
    const deps = hub.deps(agentActor("a"), spawns.spawnerFor("a"));
    const counted = {
      ...deps,
      api: {
        ...deps.api,
        check: async (input: Parameters<typeof deps.api.check>[0]) => {
          checks.count += 1;
          return deps.api.check(input);
        },
      },
    };
    const controller = new AbortController();
    aborts.push(controller);
    const waiting = waitForIncident(counted, {
      ref: id,
      spawn: true,
      signal: controller.signal,
    });
    waiters.push(waiting);
    await vi.waitFor(async () => {
      expect(await affectedKeys(hub, id)).toHaveLength(1);
      expect(hub.scheduler.pending()).toBeGreaterThanOrEqual(1);
    }, settle);

    // Locally the lease has lapsed; on Hub's clock it still has a minute.
    const checksBeforeAdvance = checks.count;
    hub.scheduler.advance(
      Date.parse(lease.leaseExpiresAt) - hub.scheduler.now(),
    );
    await vi.waitFor(() => {
      expect(checks.count).toBeGreaterThan(checksBeforeAdvance);
    }, settle);
    expect(await commandStateOf(hub, id)).toBe("dispatching");
    expect(checks.count).toBeLessThanOrEqual(4);
    expect(spawns.calls).toEqual([]);

    hub.scheduler.advance(lagMs);
    await vi.waitFor(() => {
      expect(spawns.calls).toHaveLength(1);
    }, settle);
  });

  test("a signal that fired before wait registered its listener still cancels it", async () => {
    const hub = await newHub();
    const incident = await hub.declare({ systems: ["storage"] });
    const controller = new AbortController();
    controller.abort();
    const spawns = fakeSpawns();

    const outcome = await waitForIncident(
      hub.deps(agentActor("a"), spawns.spawnerFor("a")),
      { ref: incident.identifier, spawn: true, signal: controller.signal },
    );

    expect(outcome).toMatchObject({
      outcome: "canceled",
      incident: { identifier: incident.identifier },
    });
    await expect(affectedKeys(hub, incident.identifier)).resolves.toEqual([]);
    expect(spawns.calls).toEqual([]);
  });
});

describe("toolkit incident wait fallbacks", () => {
  test("--no-spawn takes command directly once the grace passes", async () => {
    const hub = await newHub();
    const incident = await hub.declare({ systems: ["storage"] });
    const spawns = fakeSpawns();
    const waiter = agentActor("a");
    const waiting = startWaiter(hub, waiter, spawns.spawnerFor("a"), {
      ref: incident.identifier,
      spawn: false,
    });
    await vi.waitFor(async () => {
      expect(await affectedKeys(hub, incident.identifier)).toHaveLength(1);
      expect(hub.scheduler.pending()).toBeGreaterThanOrEqual(1);
    }, settle);
    hub.scheduler.advance(GRACE_MS);
    await expect(waiting).resolves.toMatchObject({
      outcome: "commander",
      via: "took",
      incident: { command: { state: "owned", commander: { key: waiter.key } } },
    });
    expect(spawns.calls).toEqual([]);
  });

  test("maintenance is waited on but never taken over or dispatched", async () => {
    const hub = await newHub();
    const declarer = agentActor("declarer");
    const window = await hub.declare({
      kind: "maintenance",
      systems: ["storage"],
      title: "Storage firmware upgrade",
      scheduledStart: new Date(hub.scheduler.now()).toISOString(),
      scheduledEnd: new Date(hub.scheduler.now() + 3_600_000).toISOString(),
    });
    const started = await hub.api.changeStatus({
      actor: declarer,
      ref: window.identifier,
      expectedRevision: window.revision,
      status: "in_progress",
    });
    const spawns = fakeSpawns();
    const waiting = startWaiter(hub, agentActor("a"), spawns.spawnerFor("a"), {
      ref: window.identifier,
    });
    await vi.waitFor(async () => {
      expect(await affectedKeys(hub, window.identifier)).toHaveLength(1);
    }, settle);
    hub.scheduler.advance(GRACE_MS);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    const detail = await hub.api.byRef(window.identifier);
    expect(detail.command.state).toBe("none");
    expect(spawns.calls).toEqual([]);
    await hub.api.resolve({
      actor: declarer,
      ref: window.identifier,
      expectedRevision: detail.revision,
      note: "Firmware upgraded; writes verified.",
      force: true,
    });
    await expect(waiting).resolves.toMatchObject({
      outcome: "resolved",
      incident: { kind: "maintenance", status: "completed" },
      dispatches: [],
    });
    expect(spawns.calls).toEqual([]);
    expect(started.status).toBe("in_progress");
  });

  test("spawning disabled by flag falls back to taking command", async () => {
    const hub = await newHub();
    // The fixture seeds a dispatch lease, so the flag goes off after startup.
    hub.hub.settings.current = {
      ...hub.hub.settings.current,
      takeoverSpawnEnabled: false,
    };
    const incident = await hub.declare({ systems: ["storage"] });
    const spawns = fakeSpawns();
    const waiting = startWaiter(hub, agentActor("a"), spawns.spawnerFor("a"), {
      ref: incident.identifier,
    });
    await vi.waitFor(() => {
      expect(hub.scheduler.pending()).toBeGreaterThanOrEqual(1);
    }, settle);
    hub.scheduler.advance(GRACE_MS);
    await expect(waiting).resolves.toMatchObject({
      outcome: "commander",
      via: "took",
    });
    expect(spawns.calls).toEqual([]);
  });

  test("a dropped stream reconnects with backoff and refetches what it missed", async () => {
    const hub = await newHub();
    const incident = await hub.declare({
      systems: ["storage"],
      takeCommand: true,
    });
    const connections: string[] = [];
    // Fake SSE: the first connection fails; the second opens and stays open.
    const stream: IncidentStream = (identifier, signal, handlers) => {
      connections.push(identifier ?? "*");
      if (connections.length === 1)
        return Promise.reject(new Error("ECONNRESET"));
      handlers.onOpen();
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          resolve();
        });
      });
    };
    const waiter = agentActor("a");
    const waiting = waitForIncident(
      { ...hub.deps(waiter, fakeSpawns().spawnerFor("a")), stream },
      { ref: incident.identifier, spawn: true },
    );
    await vi.waitFor(() => {
      expect(connections).toHaveLength(1);
      expect(hub.logs.some((line) => line.includes("ECONNRESET"))).toBe(true);
    }, settle);
    const current = await hub.api.byRef(incident.identifier);
    await hub.api.resolve({
      actor: agentActor("declarer"),
      ref: incident.identifier,
      expectedRevision: current.revision,
      note: "Fixed while the waiter was disconnected.",
    });
    hub.scheduler.advance(1000);
    await expect(waiting).resolves.toMatchObject({ outcome: "resolved" });
    expect(connections).toEqual([incident.identifier, incident.identifier]);
  });
});
