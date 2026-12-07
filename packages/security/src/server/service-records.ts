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
import { NotFoundError, ValidationError } from "#infrastructure/repository.ts";
import { buildLearningSummary, buildScanSummary } from "#server/read-model.ts";
import {
  publishEvent,
  recordActor,
  requireProject,
  requireProjectById,
  resolveOptionalSubmoduleId,
  type ServiceDeps,
} from "#server/service-helpers.ts";

type ListScansParsed = z.output<typeof ListScansInputSchema>;
type LogScanParsed = z.output<typeof LogScanInputSchema>;
type DeleteScanParsed = z.output<typeof DeleteScanInputSchema>;
type ListLearningsParsed = z.output<typeof ListLearningsInputSchema>;
type UpsertLearningParsed = z.output<typeof UpsertLearningInputSchema>;
type DeleteLearningParsed = z.output<typeof DeleteLearningInputSchema>;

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
};

export function createScansAndLearningsService(
  deps: ServiceDeps,
): ScansAndLearningsService {
  const { repository, clock, newId } = deps;

  return {
    listScans: async (input) => {
      const project = await requireProject(repository, input.projectSlug);
      const [scans, findings] = await Promise.all([
        repository.listScans(project.id, input.limit),
        repository.listFindings({ projectId: project.id }),
      ]);
      const actorIds = scans.flatMap((scan) =>
        scan.actorId === null ? [] : [scan.actorId],
      );
      const actors = await repository.actorsById(actorIds);
      const countByScan = new Map<string, number>();
      for (const finding of findings) {
        if (finding.scanId !== null) {
          countByScan.set(
            finding.scanId,
            (countByScan.get(finding.scanId) ?? 0) + 1,
          );
        }
      }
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
      const [project, findings, actors] = await Promise.all([
        requireProjectById(repository, scan.projectId),
        repository.listFindings({ projectId: scan.projectId }),
        scan.actorId === null
          ? Promise.resolve(new Map())
          : repository.actorsById([scan.actorId]),
      ]);
      const findingCount = findings.filter(
        (finding) => finding.scanId === scan.id,
      ).length;
      return buildScanSummary({
        scan,
        projectSlug: project.slug,
        actors,
        findingCount,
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
      const now = clock();
      const existing = await repository.findLearningById(input.id);
      if (existing === null)
        throw new NotFoundError(`Learning ${input.id} not found`);
      const project = await requireProjectById(repository, existing.projectId);
      await recordActor(deps, input.actor, now);
      await repository.deleteLearning(existing.id);
      publishEvent(deps, {
        entity: "learning",
        action: "deleted",
        projectSlug: project.slug,
        id: existing.id,
      });
      return { deleted: true, id: existing.id };
    },
  };
}
