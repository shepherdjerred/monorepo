import type { z } from "zod";
import {
  isOpenFindingStatus,
  type AttackSurfaceMap,
  type DeleteProjectInputSchema,
  type DeleteResult,
  type DeleteSubmoduleInputSchema,
  type ProjectSummary,
  type SubmoduleSummary,
  type UpsertProjectInputSchema,
  type UpsertSubmoduleInputSchema,
} from "#shared/contract.ts";
import { buildAttackSurfaceMap } from "#domain/coverage.ts";
import {
  NotFoundError,
  type SecurityRepository,
} from "#infrastructure/repository.ts";
import type { SecurityEventBus } from "#server/event-bus.ts";
import type { FetchFindingMentions } from "#server/mentions.ts";
import { buildSubmoduleSummary } from "#server/read-model.ts";
import {
  createFindingsService,
  type FindingsService,
} from "#server/service-findings.ts";
import {
  loadProjectSummary,
  publishEvent,
  recordActor,
  requireProject,
} from "#server/service-helpers.ts";
import {
  createPointsService,
  type PointsService,
} from "#server/service-points.ts";
import {
  createScansAndLearningsService,
  type ScansAndLearningsService,
} from "#server/service-records.ts";

type UpsertProjectParsed = z.output<typeof UpsertProjectInputSchema>;
type DeleteProjectParsed = z.output<typeof DeleteProjectInputSchema>;
type UpsertSubmoduleParsed = z.output<typeof UpsertSubmoduleInputSchema>;
type DeleteSubmoduleParsed = z.output<typeof DeleteSubmoduleInputSchema>;

export type SecurityServiceOptions = {
  readonly repository: SecurityRepository;
  readonly bus: SecurityEventBus;
  readonly clock: () => Date;
  readonly newId: () => string;
  readonly fetchFindingMentions?: FetchFindingMentions | undefined;
};

export type SecurityService = PointsService &
  FindingsService &
  ScansAndLearningsService & {
    readonly ready: () => Promise<boolean>;
    readonly close: () => Promise<void>;

    readonly listProjects: () => Promise<ProjectSummary[]>;
    readonly getProject: (slug: string) => Promise<ProjectSummary>;
    readonly upsertProject: (
      input: UpsertProjectParsed,
    ) => Promise<ProjectSummary>;
    readonly deleteProject: (
      input: DeleteProjectParsed,
    ) => Promise<DeleteResult>;

    readonly listSubmodules: (
      projectSlug: string,
    ) => Promise<SubmoduleSummary[]>;
    readonly upsertSubmodule: (
      input: UpsertSubmoduleParsed,
    ) => Promise<SubmoduleSummary>;
    readonly deleteSubmodule: (
      input: DeleteSubmoduleParsed,
    ) => Promise<DeleteResult>;

    readonly attackSurfaceMap: (
      projectSlug: string,
    ) => Promise<AttackSurfaceMap>;
  };

export function createSecurityService(
  options: SecurityServiceOptions,
): SecurityService {
  const { repository, clock, newId } = options;
  const pointsService = createPointsService(options);
  const findingsService = createFindingsService(options);
  const recordsService = createScansAndLearningsService(options);

  return {
    ...pointsService,
    ...findingsService,
    ...recordsService,

    ready: () => repository.ping(),
    close: () => repository.close(),

    listProjects: async () => {
      const projects = await repository.listProjects();
      return Promise.all(
        projects.map((project) => loadProjectSummary(repository, project)),
      );
    },

    getProject: async (slug) => {
      const project = await requireProject(repository, slug);
      return loadProjectSummary(repository, project);
    },

    upsertProject: async (input) => {
      const now = clock();
      await recordActor(options, input.actor, now);
      const saved = await repository.upsertProject({
        id: newId(),
        slug: input.slug,
        name: input.name,
        ...(input.repoUrl === undefined ? {} : { repoUrl: input.repoUrl }),
        ...(input.defaultBranch === undefined
          ? {}
          : { defaultBranch: input.defaultBranch }),
        ...(input.description === undefined
          ? {}
          : { description: input.description }),
        now,
      });
      publishEvent(options, {
        entity: "project",
        action: "upserted",
        projectSlug: saved.slug,
        id: saved.id,
      });
      return loadProjectSummary(repository, saved);
    },

    deleteProject: async (input) => {
      const now = clock();
      const project = await requireProject(repository, input.slug);
      await recordActor(options, input.actor, now);
      await repository.deleteProject(project.id);
      publishEvent(options, {
        entity: "project",
        action: "deleted",
        projectSlug: project.slug,
        id: project.id,
      });
      return { deleted: true, id: project.id };
    },

    listSubmodules: async (projectSlug) => {
      const project = await requireProject(repository, projectSlug);
      const [submodules, points, findings] = await Promise.all([
        repository.listSubmodules(project.id),
        repository.listPoints({ projectId: project.id }),
        repository.listFindings({ projectId: project.id }),
      ]);
      return submodules.map((submodule) =>
        buildSubmoduleSummary({
          projectSlug: project.slug,
          submodule,
          points: points.filter((point) => point.submoduleId === submodule.id),
          findings: findings.filter(
            (finding) => finding.submoduleId === submodule.id,
          ),
        }),
      );
    },

    upsertSubmodule: async (input) => {
      const now = clock();
      const project = await requireProject(repository, input.projectSlug);
      await recordActor(options, input.actor, now);
      const saved = await repository.upsertSubmodule({
        id: newId(),
        projectId: project.id,
        slug: input.slug,
        name: input.name,
        ...(input.description === undefined
          ? {}
          : { description: input.description }),
        ...(input.exposure === undefined ? {} : { exposure: input.exposure }),
        ...(input.pathGlobs === undefined
          ? {}
          : { pathGlobs: input.pathGlobs }),
        ...(input.sortOrder === undefined
          ? {}
          : { sortOrder: input.sortOrder }),
        now,
      });
      const [points, findings] = await Promise.all([
        repository.listPoints({
          projectId: project.id,
          submoduleId: saved.id,
        }),
        repository.listFindings({
          projectId: project.id,
          submoduleId: saved.id,
        }),
      ]);
      publishEvent(options, {
        entity: "submodule",
        action: "upserted",
        projectSlug: project.slug,
        id: saved.id,
      });
      return buildSubmoduleSummary({
        projectSlug: project.slug,
        submodule: saved,
        points,
        findings,
      });
    },

    deleteSubmodule: async (input) => {
      const now = clock();
      const project = await requireProject(repository, input.projectSlug);
      const submodule = await repository.findSubmoduleBySlug(
        project.id,
        input.slug,
      );
      if (submodule === null) {
        throw new NotFoundError(
          `Submodule "${input.slug}" not found in project "${project.slug}"`,
        );
      }
      await recordActor(options, input.actor, now);
      await repository.deleteSubmodule(submodule.id);
      publishEvent(options, {
        entity: "submodule",
        action: "deleted",
        projectSlug: project.slug,
        id: submodule.id,
      });
      return { deleted: true, id: submodule.id };
    },

    attackSurfaceMap: async (projectSlug) => {
      const project = await requireProject(repository, projectSlug);
      const [projectSummary, submodules, points, findings] = await Promise.all([
        loadProjectSummary(repository, project),
        repository.listSubmodules(project.id),
        repository.listPoints({ projectId: project.id }),
        repository.listFindings({ projectId: project.id }),
      ]);
      const openFindings = findings.filter((finding) =>
        isOpenFindingStatus(finding.status),
      );
      return buildAttackSurfaceMap(
        projectSummary,
        submodules,
        points,
        openFindings,
      );
    },
  };
}
