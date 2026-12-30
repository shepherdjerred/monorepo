import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import { z } from "zod";
import {
  ExperimentSchema,
  formatExperimentIdentifier,
  type Experiment,
  type ExperimentEvent,
  type ExperimentSummary,
} from "./contract.ts";
import {
  evidenceStatsFromTimeline,
  isDue,
  summaryOf,
  type ExperimentState,
} from "./domain.ts";

const ExperimentSnapshotSchema = ExperimentSchema.omit({
  identifier: true,
  timeline: true,
});
const ExperimentStateSchema = ExperimentSnapshotSchema.omit({ isDue: true });
const LegacyEvidenceFields = {
  evidenceCount: z.int().nonnegative().optional(),
  lastEvidenceAt: z.iso.datetime({ offset: true }).nullable().optional(),
};
const StoredExperimentSnapshotSchema =
  ExperimentSnapshotSchema.extend(LegacyEvidenceFields);
const StoredExperimentStateSchema =
  ExperimentStateSchema.extend(LegacyEvidenceFields);

type EvidenceStats = {
  readonly evidenceCount: number;
  readonly lastEvidenceAt: string | null;
};

type EvidenceAggRow = {
  experiment_id: string;
  evidence_count: number;
  last_evidence_at: string | null;
};

function missingEvidenceStats(stored: {
  evidenceCount?: number | undefined;
  lastEvidenceAt?: string | null | undefined;
}): boolean {
  return (
    stored.evidenceCount === undefined || stored.lastEvidenceAt === undefined
  );
}

function hydrateEvidence<
  T extends {
    evidenceCount?: number | undefined;
    lastEvidenceAt?: string | null | undefined;
  },
>(
  stored: T,
  stats?: EvidenceStats,
): Omit<T, "evidenceCount" | "lastEvidenceAt"> & EvidenceStats {
  return {
    ...stored,
    evidenceCount: stored.evidenceCount ?? stats?.evidenceCount ?? 0,
    lastEvidenceAt:
      stored.lastEvidenceAt === undefined
        ? (stats?.lastEvidenceAt ?? null)
        : stored.lastEvidenceAt,
  };
}

async function loadEvidenceStatsByExperiment(
  db: PrismaClient,
  ids: readonly string[],
): Promise<Map<string, EvidenceStats>> {
  const stats = new Map<string, EvidenceStats>();
  if (ids.length === 0) return stats;
  const rows = await db.$queryRaw<EvidenceAggRow[]>(Prisma.sql`
    SELECT
      m."experiment_id"::text AS "experiment_id",
      COUNT(*)::int AS "evidence_count",
      (ARRAY_AGG(m."event"->>'at' ORDER BY m."revision" DESC))[1] AS "last_evidence_at"
    FROM "experiment_mutations" m
    WHERE m."experiment_id" IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      AND m."event"->>'kind' = 'evidence'
    GROUP BY m."experiment_id"
  `);
  for (const row of rows) {
    stats.set(row.experiment_id.toLowerCase(), {
      evidenceCount: row.evidence_count,
      lastEvidenceAt: row.last_evidence_at,
    });
  }
  return stats;
}

async function hydrateStoredState(
  row: { id: string; revision: number; state: Prisma.JsonValue } | null,
  loadTimeline: (id: string, revision: number) => Promise<ExperimentEvent[]>,
): Promise<ExperimentState | undefined> {
  if (row === null) return undefined;
  const stored = StoredExperimentStateSchema.parse(row.state);
  if (!missingEvidenceStats(stored)) return hydrateEvidence(stored);
  const events = await loadTimeline(row.id, row.revision);
  return hydrateEvidence(stored, evidenceStatsFromTimeline(events));
}

async function hydrateListSummaries(
  db: PrismaClient,
  rows: readonly { id: string; state: Prisma.JsonValue; number: number }[],
  today: string,
): Promise<ExperimentSummary[]> {
  const parsed = rows.map(({ id, state, number }) => ({
    id,
    stored: StoredExperimentStateSchema.parse(state),
    number,
  }));
  const legacyIds = parsed
    .filter(({ stored }) => missingEvidenceStats(stored))
    .map(({ id }) => id);
  const legacyStats = await loadEvidenceStatsByExperiment(db, legacyIds);
  return parsed.map(({ id, stored, number }) => ({
    ...summaryOf(
      hydrateEvidence(stored, legacyStats.get(id.toLowerCase())),
      today,
    ),
    identifier: formatExperimentIdentifier(number),
  }));
}

async function hydrateExperimentRecord(
  row: { id: string; number: number; state: Prisma.JsonValue },
  today: string,
  loadTimeline: (id: string, revision: number) => Promise<ExperimentEvent[]>,
): Promise<Experiment> {
  const stored = StoredExperimentStateSchema.parse(row.state);
  const events = await loadTimeline(row.id, stored.revision);
  const state = missingEvidenceStats(stored)
    ? hydrateEvidence(stored, evidenceStatsFromTimeline(events))
    : hydrateEvidence(stored);
  return {
    ...state,
    identifier: formatExperimentIdentifier(row.number),
    isDue: isDue(state, today),
    timeline: events,
  };
}

async function hydrateReplaySnapshot(
  rawResult: Prisma.JsonValue,
  experimentNumber: number,
  loadTimeline: (id: string, revision: number) => Promise<ExperimentEvent[]>,
): Promise<Experiment> {
  const saved = StoredExperimentSnapshotSchema.parse(rawResult);
  const events = await loadTimeline(saved.id, saved.revision);
  const hydrated = missingEvidenceStats(saved)
    ? hydrateEvidence(saved, evidenceStatsFromTimeline(events))
    : hydrateEvidence(saved);
  return {
    ...hydrated,
    identifier: formatExperimentIdentifier(experimentNumber),
    timeline: events,
  };
}

export const PostgresEvidence = {
  hydrateStoredState,
  hydrateListSummaries,
  hydrateExperimentRecord,
  hydrateReplaySnapshot,
};
