import { isOpenStatus } from "#shared/contract.ts";
import { heldSystems } from "#domain/dedupe.ts";
import {
  compareOpenPriority,
  type IncidentRecord,
  type NewEvent,
  type Transition,
} from "#domain/model.ts";
import type { SignalWatermark } from "#domain/watermark.ts";
import {
  RevisionConflictError,
  SystemsTakenError,
  type ActorRecord,
  type IncidentFilter,
  type IncidentsRepository,
  type SignalWrite,
} from "#infrastructure/repository.ts";

/** Run synchronous work as a promise; a throw becomes a rejection. */
function run<T>(work: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(work());
  });
}

function watermarkKey(source: string, key: string): string {
  return JSON.stringify([source, key]);
}

function newestFirst(a: IncidentRecord, b: IncidentRecord): number {
  return b.declaredAt.getTime() - a.declaredAt.getTime();
}

function matches(record: IncidentRecord, filter: IncidentFilter): boolean {
  const wanted =
    filter.state === "all" ||
    (filter.state === "open") === isOpenStatus(record.status);
  const kind = filter.kind === undefined || record.kind === filter.kind;
  const system =
    filter.system === undefined || record.systems.includes(filter.system);
  return wanted && kind && system;
}

/**
 * Same contract as the Prisma repository, held in process memory. Each
 * operation runs synchronously, so its compare-and-set is atomic exactly like
 * the conditional UPDATE it stands in for.
 */
export function createInMemoryIncidentsRepository(): IncidentsRepository {
  const actors = new Map<string, ActorRecord>();
  const incidents = new Map<string, IncidentRecord>();
  const events = new Map<string, NewEvent[]>();
  const watermarks = new Map<string, SignalWatermark>();
  let nextNumber = 1;

  const claimSystems = (record: IncidentRecord) => {
    const taken = new Set<string>();
    for (const other of incidents.values())
      if (other.id !== record.id)
        for (const system of heldSystems(other)) taken.add(system);
    const clash = heldSystems(record).filter((system) => taken.has(system));
    if (clash.length > 0) throw new SystemsTakenError(clash);
  };

  const store = (record: IncidentRecord, added: readonly NewEvent[]) => {
    incidents.set(record.id, record);
    events.set(record.id, [...(events.get(record.id) ?? []), ...added]);
    return record;
  };

  // Each prepare step validates and returns the write to apply, so a signal
  // write checks every compare-and-set before changing anything.
  const prepareCreate = (transition: Transition) => {
    claimSystems(transition.next);
    return () => {
      const record = { ...transition.next, number: nextNumber, revision: 0 };
      nextNumber += 1;
      return store(record, transition.events);
    };
  };

  const prepareCommit = (previous: IncidentRecord, transition: Transition) => {
    if (incidents.get(previous.id)?.revision !== previous.revision)
      throw new RevisionConflictError(previous.id);
    claimSystems(transition.next);
    return () =>
      store(
        { ...transition.next, revision: previous.revision + 1 },
        transition.events,
      );
  };

  const prepareWatermark = (watermark: SignalWrite["watermark"]) => {
    const { next, previous } = watermark;
    const id = watermarkKey(next.source, next.key);
    if (watermarks.get(id)?.revision !== previous?.revision)
      throw new RevisionConflictError(`signal ${next.source}/${next.key}`);
    return () => {
      watermarks.set(id, {
        ...next,
        revision: previous === null ? 0 : previous.revision + 1,
      });
    };
  };

  const byKey = (key: string) =>
    [...actors.values()].find((actor) => actor.key === key) ?? null;

  return {
    ping: () => Promise.resolve(true),
    close: () => Promise.resolve(),

    upsertActor: (input, now) =>
      run(() => {
        const existing = byKey(input.key);
        const actor: ActorRecord = {
          id: existing?.id ?? crypto.randomUUID(),
          key: input.key,
          kind: input.kind,
          name: input.name,
          metadata: input.metadata ?? existing?.metadata ?? null,
          lastSeenAt: now,
        };
        actors.set(actor.id, actor);
        return actor;
      }),

    findActorByKey: (key) => run(() => byKey(key)),

    actorsById: (ids) =>
      run(
        () =>
          new Map(
            ids.flatMap((id) => {
              const actor = actors.get(id);
              return actor === undefined ? [] : [[id, actor] as const];
            }),
          ),
      ),

    findIncident: (lookup) =>
      run(() =>
        "id" in lookup
          ? (incidents.get(lookup.id) ?? null)
          : ([...incidents.values()].find(
              (record) => record.number === lookup.number,
            ) ?? null),
      ),

    listIncidents: (filter) =>
      run(() =>
        [...incidents.values()]
          .filter((record) => matches(record, filter))
          .sort(filter.state === "open" ? compareOpenPriority : newestFirst)
          .slice(0, filter.limit),
      ),

    openIncidents: () =>
      run(() =>
        [...incidents.values()]
          .filter((record) => isOpenStatus(record.status))
          .sort(newestFirst),
      ),

    timeline: (incidentId) => run(() => [...(events.get(incidentId) ?? [])]),

    findMentionCandidates: (query) =>
      run(() => {
        const lowerTokens = query.tokens.map((token) => token.toLowerCase());
        const lowerLinkRefs = new Set(
          query.linkRefs.map((ref) => ref.toLowerCase()),
        );
        const linkKinds = new Set(query.linkKinds);
        const hasToken = (text: string | null | undefined) => {
          if (text === null || text === undefined || text === "") return false;
          const lower = text.toLowerCase();
          return lowerTokens.some((token) => lower.includes(token));
        };
        return [...incidents.values()]
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
          .flatMap((incident) => {
            const incidentEvents = events.get(incident.id) ?? [];
            const linkHit = incident.links.some(
              (link) =>
                (linkKinds.has(link.kind) &&
                  lowerLinkRefs.has(link.ref.toLowerCase())) ||
                hasToken(link.ref) ||
                hasToken(link.url),
            );
            const textHit =
              hasToken(incident.title) ||
              hasToken(incident.summary) ||
              hasToken(incident.impact) ||
              hasToken(incident.exitCondition) ||
              hasToken(incident.resolutionNote) ||
              incidentEvents.some((event) => hasToken(event.body));
            return linkHit || textHit
              ? [
                  {
                    incident,
                    events: incidentEvents
                      .filter((event) => event.body !== null)
                      .sort((a, b) => a.seq - b.seq),
                  },
                ]
              : [];
          })
          .slice(0, query.limit);
      }),

    create: (transition) => run(() => prepareCreate(transition)()),

    commit: (previous, transition) =>
      run(() => prepareCommit(previous, transition)()),

    findSignalWatermark: (source, key) =>
      run(() => watermarks.get(watermarkKey(source, key)) ?? null),

    commitSignal: (write) =>
      run(() => {
        const advance = prepareWatermark(write.watermark);
        const incident = write.incident;
        let apply: (() => IncidentRecord) | null = null;
        if (incident !== null)
          apply =
            incident.previous === null
              ? prepareCreate(incident.transition)
              : prepareCommit(incident.previous, incident.transition);
        advance();
        return apply === null ? null : apply();
      }),
  };
}
