/**
 * Signal watermark, mention candidate, and timestamp cases for the
 * `IncidentsRepository` contract.
 */
import type {
  ManualClock,
  StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { expect } from "vitest";
import { declare, postUpdate } from "#domain/incident.ts";
import {
  begin,
  emit,
  patch,
  type ActorRef,
  type IncidentRecord,
} from "#domain/model.ts";
import {
  RevisionConflictError,
  type IncidentsRepository,
} from "#infrastructure/repository.ts";
import { declareFields, SETTINGS } from "#testing/records.ts";

export type IncidentsContractCase = {
  readonly title: string;
  readonly run: (h: StoreHarness<IncidentsRepository>) => Promise<void>;
};

export const makeIncidentIds = () => () => crypto.randomUUID();

export async function seedIncidentActor(
  h: StoreHarness<IncidentsRepository>,
  key: string,
  name: string,
): Promise<ActorRef> {
  const created = await h.store.upsertActor(
    { key, kind: "agent", name },
    h.clock.now(),
  );
  return {
    id: created.id,
    key: created.key,
    kind: created.kind,
    metadata: created.metadata,
  };
}

export function declareIncidentTx(
  clock: ManualClock,
  who: ActorRef,
  newId: () => string,
  overrides: Parameters<typeof declareFields>[0] = {},
) {
  return declare(
    declareFields(overrides),
    { now: clock.now(), actor: who, newId },
    { open: [], takeoverGraceSeconds: SETTINGS.takeoverGraceSeconds },
  );
}

export async function createIncidentOne(
  h: StoreHarness<IncidentsRepository>,
  who: ActorRef,
  ids: () => string,
  overrides: Parameters<typeof declareFields>[0] = {},
): Promise<IncidentRecord> {
  return h.store.create(declareIncidentTx(h.clock, who, ids, overrides));
}

function watermarkWrite(
  clock: ManualClock,
  key: string,
  firing: boolean,
  previous: Parameters<
    IncidentsRepository["commitSignal"]
  >[0]["watermark"]["previous"] = null,
) {
  return {
    previous,
    next: {
      source: "main-ci" as const,
      key,
      firing,
      lastObservedAt: clock.now(),
    },
  };
}

export const incidentsSignalsContractCases: readonly IncidentsContractCase[] = [
  {
    title:
      "[txn] commitSignal atomically advances watermark and incident, rolling back both on conflict",
    async run(h) {
      const ids = makeIncidentIds();
      const who = await seedIncidentActor(h, "agent:signal", "Signal");
      expect(
        await h.store.findSignalWatermark("main-ci", "main-ci:main"),
      ).toBeNull();

      const created = await h.store.commitSignal({
        watermark: watermarkWrite(h.clock, "main-ci:main", true),
        incident: {
          previous: null,
          transition: declareIncidentTx(h.clock, who, ids, {
            title: "main is red",
            systems: ["main-ci"],
          }),
        },
      });
      if (created === null) throw new Error("expected created incident");
      expect(created.number).toBe(1);

      const watermark = await h.store.findSignalWatermark(
        "main-ci",
        "main-ci:main",
      );
      expect(watermark?.revision).toBe(0);

      h.clock.advance(1000);
      const conflictTx = declareIncidentTx(h.clock, who, ids, {
        title: "Duplicate signal incident",
        systems: ["delivery"],
      });
      await expect(
        h.store.commitSignal({
          watermark: watermarkWrite(h.clock, "main-ci:main", true),
          incident: { previous: null, transition: conflictTx },
        }),
      ).rejects.toThrow(RevisionConflictError);
      expect(await h.store.findIncident({ id: conflictTx.next.id })).toBeNull();

      h.clock.advance(1000);
      const staleIncident: IncidentRecord = { ...created, revision: 99 };
      const staleTx = emit(
        patch(begin(staleIncident), { updatedAt: h.clock.now() }),
        { now: h.clock.now(), actor: who, newId: ids },
        { type: "update", body: "Should roll back" },
      );
      await expect(
        h.store.commitSignal({
          watermark: watermarkWrite(h.clock, "main-ci:main", false, watermark),
          incident: { previous: staleIncident, transition: staleTx },
        }),
      ).rejects.toThrow(RevisionConflictError);

      const afterRollback = await h.store.findSignalWatermark(
        "main-ci",
        "main-ci:main",
      );
      expect(afterRollback?.revision).toBe(0);
      expect(afterRollback?.firing).toBe(true);
    },
  },
  {
    title:
      "[case] findMentionCandidates matches tokens case-insensitively and returns non-null body events",
    async run(h) {
      const ids = makeIncidentIds();
      const who = await seedIncidentActor(h, "agent:mentions", "Mentions");

      const first = await createIncidentOne(h, who, ids, {
        title: "Woodpecker Queue Stalled",
        systems: ["main-ci"],
        links: [{ kind: "tracker-issue", ref: "AI-1721" }],
      });
      h.clock.advance(1000);
      await h.store.commit(
        first,
        postUpdate(
          first,
          { now: h.clock.now(), actor: who, newId: ids },
          "Tracked under AI-1721 follow-up",
        ),
      );
      h.clock.advance(1000);
      await createIncidentOne(h, who, ids, {
        title: "Unrelated storage alert",
        systems: ["storage"],
      });

      const byToken = await h.store.findMentionCandidates({
        tokens: ["woodpecker"],
        linkKinds: [],
        linkRefs: [],
        limit: 10,
      });
      expect(byToken).toHaveLength(1);
      expect(byToken[0]?.incident.id).toBe(first.id);
      expect(byToken[0]?.events.every((e) => e.body !== null)).toBe(true);
      expect(
        byToken[0]?.events.some(
          (e) => e.body === "Tracked under AI-1721 follow-up",
        ),
      ).toBe(true);

      const byLink = await h.store.findMentionCandidates({
        tokens: [],
        linkKinds: ["tracker-issue"],
        linkRefs: ["AI-1721"],
        limit: 10,
      });
      expect(byLink.map((item) => item.incident.id)).toEqual([first.id]);
    },
  },
  {
    title:
      "[time] millisecond UTC timestamps round-trip on actors, incidents, events, and watermarks",
    async run(h) {
      const ids = makeIncidentIds();
      const exactMs = h.clock.nowMs();
      expect(exactMs % 1000).toBe(123);

      const who = await seedIncidentActor(h, "agent:clock", "Clock");
      const created = await createIncidentOne(h, who, ids, {
        title: "Timestamp precision check",
        systems: ["delivery"],
      });
      await h.store.commitSignal({
        watermark: watermarkWrite(h.clock, "main-ci:precision", true),
        incident: null,
      });

      const reloaded = await h.store.findIncident({ id: created.id });
      expect(reloaded?.declaredAt.getTime()).toBe(exactMs);
      expect(reloaded?.updatedAt.getTime()).toBe(exactMs);

      const actorRow = await h.store.findActorByKey("agent:clock");
      expect(actorRow?.lastSeenAt.getTime()).toBe(exactMs);

      const wm = await h.store.findSignalWatermark(
        "main-ci",
        "main-ci:precision",
      );
      expect(wm?.lastObservedAt.getTime()).toBe(exactMs);
    },
  },
];
