import type { z } from "zod";
import {
  findingIdentifier,
  isScannerArchive,
  type ActorInput,
  type DecideFindingInput,
  type DeleteFindingInputSchema,
  type DeleteResult,
  type FindingDetail,
  type FindingSummary,
  type ListFindingsInputSchema,
  type UpdateFindingInputSchema,
  type UpsertFindingInputSchema,
} from "#shared/contract.ts";
import type {
  FindingMentionsInputSchema,
  FindingMentionsResult,
  ResolveFindingRefResult,
} from "#shared/finding-ref.ts";
import {
  NotFoundError,
  ValidationError,
  type UpsertFindingData,
} from "#infrastructure/repository.ts";
import {
  hydrateFindingDetail,
  hydrateFindingSummaries,
  publishEvent,
  recordActor,
  requireFindingByRef,
  requireProject,
  requireProjectById,
  resolveOptionalSubmoduleId,
  resolveSeveritiesFilter,
  resolveStatusesFilter,
  validateProjectPoints,
  type ServiceDeps,
} from "#server/service-helpers.ts";

type ListFindingsParsed = z.output<typeof ListFindingsInputSchema>;
type FindingMentionsParsed = z.output<typeof FindingMentionsInputSchema>;
type UpsertFindingParsed = z.output<typeof UpsertFindingInputSchema>;
type UpdateFindingParsed = z.output<typeof UpdateFindingInputSchema>;
type DeleteFindingParsed = z.output<typeof DeleteFindingInputSchema>;

export type FindingsService = {
  readonly decideFinding: (
    input: DecideFindingInput,
    actor: ActorInput,
  ) => Promise<FindingDetail>;
  readonly listFindings: (
    input: ListFindingsParsed,
  ) => Promise<FindingSummary[]>;
  readonly getFinding: (ref: string) => Promise<FindingDetail>;
  readonly resolveFindingRef: (ref: string) => Promise<ResolveFindingRefResult>;
  readonly findingMentions: (
    input: FindingMentionsParsed,
  ) => Promise<FindingMentionsResult>;
  readonly upsertFinding: (
    input: UpsertFindingParsed,
  ) => Promise<FindingDetail>;
  readonly updateFinding: (
    input: UpdateFindingParsed,
  ) => Promise<FindingDetail>;
  readonly deleteFinding: (input: DeleteFindingParsed) => Promise<DeleteResult>;
};

function optionalFindingFields(
  input: Pick<
    UpdateFindingParsed,
    | "cwe"
    | "impact"
    | "description"
    | "reproduction"
    | "reproductionStatus"
    | "status"
    | "commit"
    | "trackerIssueKey"
    | "notes"
    | "pointIds"
  >,
) {
  return {
    ...(input.cwe === undefined ? {} : { cwe: input.cwe }),
    ...(input.impact === undefined ? {} : { impact: input.impact }),
    ...(input.description === undefined
      ? {}
      : { description: input.description }),
    ...(input.reproduction === undefined
      ? {}
      : { reproduction: input.reproduction }),
    ...(input.reproductionStatus === undefined
      ? {}
      : { reproductionStatus: input.reproductionStatus }),
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.commit === undefined ? {} : { commit: input.commit }),
    ...(input.trackerIssueKey === undefined
      ? {}
      : { trackerIssueKey: input.trackerIssueKey }),
    ...(input.notes === undefined ? {} : { notes: input.notes }),
    ...(input.pointIds === undefined ? {} : { pointIds: input.pointIds }),
  };
}

function buildUpsertFindingData(params: {
  readonly id: string;
  readonly projectId: string;
  readonly submoduleId: string | null | undefined;
  readonly input: UpsertFindingParsed;
  readonly actorId: string;
  readonly now: Date;
}): UpsertFindingData {
  const { input } = params;
  return {
    id: params.id,
    projectId: params.projectId,
    ...(input.evidenceKey === undefined
      ? {}
      : { evidenceKey: input.evidenceKey }),
    ...(params.submoduleId === undefined
      ? {}
      : { submoduleId: params.submoduleId }),
    ...(input.scanId === undefined ? {} : { scanId: input.scanId }),
    ...(input.fingerprint === undefined
      ? {}
      : { fingerprint: input.fingerprint }),
    title: input.title,
    severity: input.severity,
    category: input.category,
    ...optionalFindingFields(input),
    actorId: params.actorId,
    now: params.now,
  };
}

export function createFindingsService(deps: ServiceDeps): FindingsService {
  const { repository, clock, newId } = deps;

  return {
    listFindings: async (input) => {
      let projectId: string | undefined;
      let submoduleId: string | undefined;
      if (input.projectSlug !== undefined) {
        const project = await requireProject(repository, input.projectSlug);
        projectId = project.id;
        if (input.submoduleSlug !== undefined) {
          const sub = await repository.findSubmoduleBySlug(
            project.id,
            input.submoduleSlug,
          );
          if (sub === null) return [];
          submoduleId = sub.id;
        }
      } else if (input.submoduleSlug !== undefined) {
        throw new ValidationError("submoduleSlug filter requires projectSlug");
      }
      const statuses = resolveStatusesFilter(
        input.status,
        input.statuses,
        input.focusMode,
      );
      const severities = resolveSeveritiesFilter(
        input.severity,
        input.severities,
        input.focusMode,
      );
      if (statuses?.length === 0 || severities?.length === 0) return [];

      const records = await repository.listFindings({
        includeArchived: input.includeArchived === true,
        reassessmentRequested: input.reassessmentRequested,
        ...(projectId === undefined ? {} : { projectId }),
        ...(submoduleId === undefined ? {} : { submoduleId }),
        ...(statuses === undefined ? {} : { statuses }),
        ...(severities === undefined ? {} : { severities }),
        ...(input.category === undefined ? {} : { category: input.category }),
        ...(input.search === undefined ? {} : { search: input.search }),
        limit: input.limit,
        ...(input.offset === undefined ? {} : { offset: input.offset }),
      });
      return hydrateFindingSummaries(repository, records);
    },

    decideFinding: async (input, actor) => {
      const existing = await requireFindingByRef(repository, input.ref);
      if (isScannerArchive(existing.fingerprint) || existing.status === "fixed")
        throw new ValidationError("This finding is no longer active.");
      const now = clock();
      if (input.until !== undefined && Date.parse(input.until) <= now.getTime())
        throw new ValidationError("Choose a future expiration.");
      const actorId = await recordActor(deps, actor, now);
      const project = await requireProjectById(repository, existing.projectId);
      const decision = {
        ...(existing.evidenceKey === undefined
          ? {}
          : { evidenceKey: existing.evidenceKey }),
        action: input.action,
        rationale: input.rationale,
        actor: actor.key,
        at: now.toISOString(),
        until: input.until ?? null,
      };
      const saved = await repository.updateFinding(existing.id, {
        decisions: [decision, ...(existing.decisions ?? [])],
        reassessmentRequested: input.action === "reassess",
        expectedUpdatedAt: new Date(input.expectedUpdatedAt),
        status:
          input.action === "dismiss"
            ? "false_positive"
            : existing.status === "in_progress"
              ? "in_progress"
              : "open",
        actorId,
        now: new Date(
          Math.max(now.getTime(), existing.updatedAt.getTime() + 1),
        ),
      });
      publishEvent(deps, {
        entity: "finding",
        action: "updated",
        projectSlug: project.slug,
        id: saved.id,
        identifier: findingIdentifier(saved.number),
      });
      return hydrateFindingDetail(repository, saved);
    },

    getFinding: async (ref) => {
      const finding = await requireFindingByRef(repository, ref);
      return hydrateFindingDetail(repository, finding);
    },

    resolveFindingRef: async (ref) => {
      const finding = await requireFindingByRef(repository, ref);
      const project = await requireProjectById(repository, finding.projectId);
      const identifier = findingIdentifier(finding.number);
      return {
        findingId: finding.id,
        identifier,
        projectSlug: project.slug,
        path: `/security/${encodeURIComponent(project.slug)}/findings/${encodeURIComponent(identifier)}`,
      };
    },

    findingMentions: async (input) => {
      const finding = await requireFindingByRef(repository, input.ref);
      const identifier = findingIdentifier(finding.number);
      if (deps.fetchFindingMentions === undefined) {
        return { ref: identifier, items: [], sources: [] };
      }
      return deps.fetchFindingMentions(identifier, input.limit);
    },

    upsertFinding: async (input) => {
      const now = clock();
      const project = await requireProject(repository, input.projectSlug);
      const actorId = await recordActor(deps, input.actor, now);
      const submoduleId = await resolveOptionalSubmoduleId(
        deps,
        project.id,
        input.submoduleSlug,
      );
      if (input.scanId !== undefined && input.scanId !== null) {
        const scan = await repository.findScanById(input.scanId);
        if (scan === null)
          throw new NotFoundError(`Scan ${input.scanId} not found`);
        if (scan.projectId !== project.id)
          throw new ValidationError("Scan does not belong to this project");
      }
      if (input.pointIds !== undefined) {
        await validateProjectPoints(repository, project.id, input.pointIds);
      }

      const saved = await repository.upsertFinding(
        buildUpsertFindingData({
          id: newId(),
          projectId: project.id,
          submoduleId,
          input,
          actorId,
          now,
        }),
      );

      publishEvent(deps, {
        entity: "finding",
        action: "upserted",
        projectSlug: project.slug,
        id: saved.id,
        identifier: findingIdentifier(saved.number),
      });
      return hydrateFindingDetail(repository, saved);
    },

    updateFinding: async (input) => {
      const now = clock();
      const existing = await requireFindingByRef(repository, input.ref);
      const project = await requireProjectById(repository, existing.projectId);
      const actorId = await recordActor(deps, input.actor, now);
      const submoduleId = await resolveOptionalSubmoduleId(
        deps,
        project.id,
        input.submoduleSlug,
      );
      if (input.pointIds !== undefined) {
        await validateProjectPoints(repository, project.id, input.pointIds);
      }

      const saved = await repository.updateFinding(existing.id, {
        ...(submoduleId === undefined ? {} : { submoduleId }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.severity === undefined ? {} : { severity: input.severity }),
        ...(input.category === undefined ? {} : { category: input.category }),
        ...optionalFindingFields(input),
        actorId,
        now,
      });

      publishEvent(deps, {
        entity: "finding",
        action: "updated",
        projectSlug: project.slug,
        id: saved.id,
        identifier: findingIdentifier(saved.number),
      });
      return hydrateFindingDetail(repository, saved);
    },

    deleteFinding: async (input) => {
      const now = clock();
      const existing = await requireFindingByRef(repository, input.ref);
      const project = await requireProjectById(repository, existing.projectId);
      await recordActor(deps, input.actor, now);
      await repository.deleteFinding(existing.id);
      publishEvent(deps, {
        entity: "finding",
        action: "deleted",
        projectSlug: project.slug,
        id: existing.id,
        identifier: findingIdentifier(existing.number),
      });
      return { deleted: true, id: existing.id };
    },
  };
}
