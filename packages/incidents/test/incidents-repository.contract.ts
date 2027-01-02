/**
 * The `IncidentsRepository` contract, run on the in-memory twin in the `ci`
 * tier (`incidents-repository.memory.contract.test.ts`) and on PostgreSQL in
 * the `extended` tier
 * (`incidents-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[order]`, `[unique]`, `[txn]`,
 * `[case]`, `[time]`). `[page]` does not apply: `listIncidents` uses a bounded
 * `limit` without a cursor.
 */
import {
  runStoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import { addLink, postUpdate, resolve } from "#domain/incident.ts";
import {
  RevisionConflictError,
  SystemsTakenError,
  type IncidentsRepository,
} from "#infrastructure/repository.ts";
import {
  createIncidentOne,
  declareIncidentTx,
  incidentsSignalsContractCases,
  makeIncidentIds,
  seedIncidentActor,
  type IncidentsContractCase,
} from "./incidents-repository.signals-contract.ts";

type IncidentsHarness = StoreHarness<IncidentsRepository>;

const coreContractCases: readonly IncidentsContractCase[] = [
  {
    title:
      "[unique] upsertActor is idempotent by key, preserves metadata when omitted, and resolves by id",
    async run(h) {
      const first = await h.store.upsertActor(
        {
          key: "agent:alpha",
          kind: "agent",
          name: "Alpha",
          metadata: { branch: "feature-a", sessionId: "session-a" },
        },
        h.clock.now(),
      );
      expect(await h.store.ping()).toBe(true);
      expect(await h.store.findActorByKey("agent:missing")).toBeNull();

      h.clock.advance(1500);
      const refreshed = await h.store.upsertActor(
        { key: "agent:alpha", kind: "agent", name: "Alpha v2" },
        h.clock.now(),
      );
      expect(refreshed.id).toBe(first.id);
      expect(refreshed.name).toBe("Alpha v2");
      expect(refreshed.metadata).toEqual({
        branch: "feature-a",
        sessionId: "session-a",
      });
      expect(refreshed.lastSeenAt.getTime()).toBe(h.clock.nowMs());

      const byKey = await h.store.findActorByKey("agent:alpha");
      expect(byKey?.id).toBe(first.id);

      const batch = await h.store.actorsById([first.id, crypto.randomUUID()]);
      expect(batch.size).toBe(1);
      expect(batch.get(first.id)?.name).toBe("Alpha v2");
      const empty = await h.store.actorsById([]);
      expect(empty.size).toBe(0);
    },
  },
  {
    title:
      "[order] create assigns monotonic numbers and findIncident resolves by id or number",
    async run(h) {
      const ids = makeIncidentIds();
      const who = await seedIncidentActor(h, "agent:creator", "Creator");

      const first = await createIncidentOne(h, who, ids, {
        title: "First outage",
        systems: ["delivery"],
      });
      h.clock.advance(1000);
      const second = await createIncidentOne(h, who, ids, {
        title: "Second outage",
        systems: ["main-ci"],
      });

      expect(first.number).toBe(1);
      expect(second.number).toBe(2);
      expect(first.revision).toBe(0);

      const foundById = await h.store.findIncident({ id: first.id });
      const foundByNum = await h.store.findIncident({ number: 2 });
      expect(foundById?.number).toBe(1);
      expect(foundByNum?.id).toBe(second.id);
      expect(
        await h.store.findIncident({ id: crypto.randomUUID() }),
      ).toBeNull();
      expect(await h.store.findIncident({ number: 999 })).toBeNull();
    },
  },
  {
    title:
      "[order] listIncidents orders open by severity then newest declaredAt and openIncidents orders newest first",
    async run(h) {
      const ids = makeIncidentIds();
      const who = await seedIncidentActor(h, "agent:ops", "Ops");

      const sev2Older = await createIncidentOne(h, who, ids, {
        title: "Sev2 older",
        severity: "sev2",
        systems: ["delivery"],
      });
      h.clock.advance(1000);
      const sev1 = await createIncidentOne(h, who, ids, {
        title: "Sev1 outage",
        severity: "sev1",
        systems: ["cluster"],
      });
      h.clock.advance(1000);
      const sev2Newer = await createIncidentOne(h, who, ids, {
        title: "Sev2 newer",
        severity: "sev2",
        systems: ["main-ci"],
      });
      h.clock.advance(1000);
      const toResolve = await createIncidentOne(h, who, ids, {
        title: "Resolved incident",
        severity: "sev1",
        systems: ["observability"],
      });
      h.clock.advance(1000);
      const resolved = await h.store.commit(
        toResolve,
        resolve(
          toResolve,
          { now: h.clock.now(), actor: who, newId: ids },
          { note: "Fixed", force: true },
        ),
      );

      const openList = await h.store.listIncidents({
        state: "open",
        limit: 10,
      });
      expect(openList.map((i) => i.id)).toEqual([
        sev1.id,
        sev2Newer.id,
        sev2Older.id,
      ]);

      const limited = await h.store.listIncidents({ state: "open", limit: 2 });
      expect(limited.map((i) => i.id)).toEqual([sev1.id, sev2Newer.id]);

      const bySystem = await h.store.listIncidents({
        state: "open",
        system: "main-ci",
        limit: 10,
      });
      expect(bySystem.map((i) => i.id)).toEqual([sev2Newer.id]);

      const resolvedOnly = await h.store.listIncidents({
        state: "resolved",
        limit: 10,
      });
      expect(resolvedOnly.map((i) => i.id)).toEqual([resolved.id]);

      const allList = await h.store.listIncidents({ state: "all", limit: 10 });
      expect(allList.map((i) => i.id)).toEqual([
        resolved.id,
        sev2Newer.id,
        sev1.id,
        sev2Older.id,
      ]);

      const open = await h.store.openIncidents();
      expect(open.map((i) => i.id)).toEqual([
        sev2Newer.id,
        sev1.id,
        sev2Older.id,
      ]);
    },
  },
  {
    title:
      "[unique] claiming a system held by another open incident throws SystemsTakenError with no partial state",
    async run(h) {
      const ids = makeIncidentIds();
      const who = await seedIncidentActor(h, "agent:claimer", "Claimer");

      const first = await createIncidentOne(h, who, ids, {
        title: "Primary delivery outage",
        systems: ["delivery"],
      });
      const duplicate = declareIncidentTx(h.clock, who, ids, {
        title: "Duplicate delivery outage",
        systems: ["delivery"],
      });
      await expect(h.store.create(duplicate)).rejects.toThrow(
        SystemsTakenError,
      );
      expect(await h.store.findIncident({ id: duplicate.next.id })).toBeNull();

      h.clock.advance(1000);
      await h.store.commit(
        first,
        resolve(
          first,
          { now: h.clock.now(), actor: who, newId: ids },
          { note: "Recovered", force: true },
        ),
      );
      h.clock.advance(1000);
      const next = await createIncidentOne(h, who, ids, {
        title: "Subsequent delivery outage",
        systems: ["delivery"],
      });
      expect(next.systems).toEqual(["delivery"]);
    },
  },
  {
    title:
      "[txn] commit enforces CAS on revision, appends ordered timeline events, and rejects stale writes",
    async run(h) {
      const ids = makeIncidentIds();
      const who = await seedIncidentActor(h, "agent:commander", "Commander");

      const created = await createIncidentOne(h, who, ids, {
        title: "Cluster degraded",
        systems: ["cluster"],
      });

      h.clock.advance(500);
      const firstUpdate = await h.store.commit(
        created,
        addLink(
          created,
          { now: h.clock.now(), actor: who, newId: ids },
          {
            kind: "pr",
            ref: "8546",
            url: "https://github.com/shepherdjerred/monorepo/pull/8546",
          },
        ),
      );
      expect(firstUpdate.revision).toBe(1);

      h.clock.advance(500);
      await expect(
        h.store.commit(
          created,
          postUpdate(
            created,
            { now: h.clock.now(), actor: who, newId: ids },
            "Stale write",
          ),
        ),
      ).rejects.toThrow(RevisionConflictError);

      const loaded = await h.store.findIncident({ id: created.id });
      expect(loaded?.revision).toBe(1);
      expect(loaded?.links).toHaveLength(1);
      expect(loaded?.links[0]?.ref).toBe("8546");

      const events = await h.store.timeline(created.id);
      expect(events.map((event) => event.seq)).toEqual(
        events.map((_, index) => index + 1),
      );
      expect(events.some((event) => event.body === "Stale write")).toBe(false);
    },
  },
];

const allCases: readonly IncidentsContractCase[] = [
  ...coreContractCases,
  ...incidentsSignalsContractCases,
];

export function describeIncidentsRepositoryContract(
  label: string,
  make: () => Promise<IncidentsHarness>,
): void {
  describe(`IncidentsRepository contract (${label})`, () => {
    for (const testCase of allCases) {
      it(testCase.title, () => runStoreContractCase(make, testCase.run));
    }
  });
}
