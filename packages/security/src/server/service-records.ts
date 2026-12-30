import type { z } from "zod";
import type {
  DeleteLearningInputSchema,
  DeleteResult,
  DeleteScanInputSchema,
  LearningSummary,
  ListLearningsInputSchema,
  ListScansInputSchema,
  LogScanInputSchema,
  ScanSummary,
  UpsertLearningInputSchema,
} from "#shared/contract.ts";
import type {
  RunRetentionInputSchema,
  RunRetentionResult,
} from "#shared/retention-contract.ts";
import {
  NotFoundError,
  ValidationError,
  type ProjectRecord,
  type PruneRetentionResult,
} from "#infrastructure/repository.ts";
import { buildLearningSummary, buildScanSummary } from "#server/read-model.ts";
import {
  publishEvent,
  recordActor,
  requireProject,
  requireProjectById,
  resolveOptionalSubmoduleId,
  type ServiceDeps,
} from "#server/service-helpers.ts";

const MS_PER_DAY = 86_400_000;
const RETENTION_SAMPLE_LIMIT = 20;

async function publishRetentionDeletes(
  deps: ServiceDeps,
  project: ProjectRecord | null,
  result: PruneRetentionResult,
): Promise<void> {
  const affectedProjectIds = new Set([
    ...result.findings.affectedProjectIds,
    ...result.scans.affectedProjectIds,
  ]);
  const projectSlugs = new Map<string, string>();
  for (const projectId of affectedProjectIds) {
    const found =
      project?.id === projectId
        ? project
        : await deps.repository.findProjectById(projectId);
    if (found !== null) projectSlugs.set(projectId, found.slug);
  }
  const emitCategory = (
    entity: "finding" | "scan",
    projectIds: readonly string[],
  ) => {
    for (const projectId of projectIds) {
      const projectSlug = projectSlugs.get(projectId);
      if (projectSlug !== undefined) {
        publishEvent(deps, { entity, action: "deleted", projectSlug });
      }
    }
  };
  emitCategory("finding", result.findings.affectedProjectIds);
  emitCategory("scan", result.scans.affectedProjectIds);
}

async function runRetentionImpl(
  deps: ServiceDeps,
  input: RunRetentionParsed,
): Promise<RunRetentionResult> {
  const { repository, clock } = deps;
  const now = clock();
  const project =
    input.projectSlug === undefined
      ? null
      : await requireProject(repository, input.projectSlug);
  await recordActor(deps, input.actor, now);
  const cutoff = new Date(now.getTime() - input.retentionDays * MS_PER_DAY);
  const result = await repository.pruneRetention({
    ...(project === null ? {} : { projectId: project.id }),
    cutoff,
    batchSize: input.batchSize,
    sampleLimit: RETENTION_SAMPLE_LIMIT,
    dryRun: input.dryRun,
    excludeIds: input.excludeIds,
  });

  if (!input.dryRun) {
    await publishRetentionDeletes(deps, project, result);
  }

  return {
    dryRun: input.dryRun,
    retentionDays: input.retentionDays,
    cutoff: cutoff.toISOString(),
    batchSize: input.batchSize,
    projectSlug: project?.slug ?? null,
    scans: {
      eligibleCount: result.scans.eligibleCount,
      deletedCount: result.scans.deletedCount,
      hasMore: result.scans.hasMore,
      sampleIds: [...result.scans.sampleIds],
    },
    findings: {
      eligibleCount: result.findings.eligibleCount,
      deletedCount: result.findings.deletedCount,
      hasMore: result.findings.hasMore,
      sampleIds: [...result.findings.sampleIds],
    },
    hasMore: result.scans.hasMore || result.findings.hasMore,
  };
}

type ListScansParsed = z.output<typeof ListScansInputSchema>;
type LogScanParsed = z.output<typeof LogScanInputSchema>;
type DeleteScanParsed = z.output<typeof DeleteScanInputSchema>;
type ListLearningsParsed = z.output<typeof ListLearningsInputSchema>;
type UpsertLearningParsed = z.output<typeof UpsertLearningInputSchema>;
type DeleteLearningParsed = z.output<typeof DeleteLearningInputSchema>;
type RunRetentionParsed = z.output<typeof RunRetentionInputSchema>;

export type ScansAndLearningsService = {
  readonly listScans: (input: ListScansParsed) => Promise<ScanSummary[]>;
  readonly getScan: (id: string) => Promise<ScanSummary>;
  readonly logScan: (input: LogScanParsed) => Promise<ScanSummary>;
  readonly deleteScan: (input: DeleteScanParsed) => Promise<DeleteResult>;

  readonly listLearnings: (
    input: ListLearningsParsed,
  ) => Promise<LearningSummary[]>;
  readonly upsertLearning: (
    input: UpsertLearningParsed,
  ) => Promise<LearningSummary>;
  readonly deleteLearning: (
    input: DeleteLearningParsed,
  ) => Promise<DeleteResult>;

  readonly runRetention: (
    input: RunRetentionParsed,
  ) => Promise<RunRetentionResult>;
};

export function createScansAndLearningsService(
  deps: ServiceDeps,
): ScansAndLearningsService {
  const { repository, clock, newId } = deps;

  return {
    listScans: async (input) => {
      const project = await requireProject(repository, input.projectSlug);
      const scans = await repository.listScans(
        project.id,
        input.limit,
        input.offset,
      );
      const actorIds = scans.flatMap((scan) =>
        scan.actorId === null ? [] : [scan.actorId],
      );
      const [actors, countByScan] = await Promise.all([
        repository.actorsById(actorIds),
        repository.countFindingsByScanIds(scans.map((scan) => scan.id)),
      ]);
      return scans.map((scan) =>
        buildScanSummary({
          scan,
          projectSlug: project.slug,
          actors,
          findingCount: countByScan.get(scan.id) ?? 0,
        }),
      );
    },

    getScan: async (id) => {
      const scan = await repository.findScanById(id);
      if (scan === null) throw new NotFoundError(`Scan ${id} not found`);
      const [project, countByScan, actors] = await Promise.all([
        requireProjectById(repository, scan.projectId),
        repository.countFindingsByScanIds([scan.id]),
        scan.actorId === null
          ? Promise.resolve(new Map())
          : repository.actorsById([scan.actorId]),
      ]);
      return buildScanSummary({
        scan,
        projectSlug: project.slug,
        actors,
        findingCount: countByScan.get(scan.id) ?? 0,
      });
    },

    logScan: async (input) => {
      const now = clock();
      const project = await requireProject(repository, input.projectSlug);
      const actorId = await recordActor(deps, input.actor, now);
      const saved = await repository.createScan({
        id: newId(),
        projectId: project.id,
        kind: input.kind,
        title: input.title,
        commit: input.commit ?? null,
        prNumber: input.prNumber ?? null,
        scope: input.scope,
        summary: input.summary,
        stats: input.stats ?? null,
        actorId,
        startedAt:
          input.startedAt === undefined ? now : new Date(input.startedAt),
        finishedAt:
          input.finishedAt === undefined || input.finishedAt === null
            ? null
            : new Date(input.finishedAt),
        now,
      });
      const actors = await repository.actorsById([actorId]);
      publishEvent(deps, {
        entity: "scan",
        action: "upserted",
        projectSlug: project.slug,
        id: saved.id,
      });
      return buildScanSummary({
        scan: saved,
        projectSlug: project.slug,
        actors,
        findingCount: 0,
      });
    },

    deleteScan: async (input) => {
      const now = clock();
      const existing = await repository.findScanById(input.id);
      if (existing === null)
        throw new NotFoundError(`Scan ${input.id} not found`);
      const project = await requireProjectById(repository, existing.projectId);
      await recordActor(deps, input.actor, now);
      await repository.deleteScan(existing.id);
      publishEvent(deps, {
        entity: "scan",
        action: "deleted",
        projectSlug: project.slug,
        id: existing.id,
      });
      return { deleted: true, id: existing.id };
    },

    listLearnings: async (input) => {
      const project = await requireProject(repository, input.projectSlug);
      let submoduleId: string | undefined;
      if (input.submoduleSlug !== undefined) {
        const sub = await repository.findSubmoduleBySlug(
          project.id,
          input.submoduleSlug,
        );
        if (sub === null) return [];
        submoduleId = sub.id;
      }
      const learnings = await repository.listLearnings({
        projectId: project.id,
        ...(submoduleId === undefined ? {} : { submoduleId }),
        ...(input.tag === undefined ? {} : { tag: input.tag }),
        ...(input.search === undefined ? {} : { search: input.search }),
        limit: input.limit,
        ...(input.offset === undefined ? {} : { offset: input.offset }),
      });
      const actorIds = learnings.flatMap((learning) =>
        learning.actorId === null ? [] : [learning.actorId],
      );
      const [submodules, actors] = await Promise.all([
        repository.listSubmodules(project.id),
        repository.actorsById(actorIds),
      ]);
      const submodulesById = new Map(submodules.map((sub) => [sub.id, sub]));
      return learnings.map((learning) =>
        buildLearningSummary({
          learning,
          projectSlug: project.slug,
          submodule:
            learning.submoduleId === null
              ? undefined
              : submodulesById.get(learning.submoduleId),
          actors,
        }),
      );
    },

    upsertLearning: async (input) => {
      const now = clock();
      const project = await requireProject(repository, input.projectSlug);
      const actorId = await recordActor(deps, input.actor, now);
      const submoduleId = await resolveOptionalSubmoduleId(
        deps,
        project.id,
        input.submoduleSlug,
      );
      if (input.id !== undefined) {
        const existing = await repository.findLearningById(input.id);
        if (existing === null)
          throw new NotFoundError(`Learning ${input.id} not found`);
        if (existing.projectId !== project.id)
          throw new ValidationError("Learning does not belong to this project");
      }
      const saved = await repository.upsertLearning({
        id: input.id ?? newId(),
        isUpdate: input.id !== undefined,
        projectId: project.id,
        ...(submoduleId === undefined ? {} : { submoduleId }),
        title: input.title,
        body: input.body,
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        actorId,
        now,
      });
      const [submodule, actors] = await Promise.all([
        saved.submoduleId === null
          ? Promise.resolve(null)
          : repository.findSubmoduleById(saved.submoduleId),
        repository.actorsById([actorId]),
      ]);
      publishEvent(deps, {
        entity: "learning",
        action: input.id === undefined ? "upserted" : "updated",
        projectSlug: project.slug,
        id: saved.id,
      });
      return buildLearningSummary({
        learning: saved,
        projectSlug: project.slug,
        submodule: submodule ?? undefined,
        actors,
      });
    },

    deleteLearning: async (input) => {
      const existing = await repository.findLearningById(input.id);
      if (existing === null)
        throw new NotFoundError(`Learning ${input.id} not found`);
      const project = await requireProjectById(repository, existing.projectId);
      await recordActor(deps, input.actor, clock());
      await repository.deleteLearning(existing.id);
      publishEvent(deps, {
        entity: "learning",
        action: "deleted",
        projectSlug: project.slug,
        id: existing.id,
      });
      return { deleted: true, id: existing.id };
    },
    runRetention: (input) => runRetentionImpl(deps, input),
  };
}
