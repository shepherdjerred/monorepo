import {
  parseFindingNumber,
  type ActorInput,
  type FindingDetail,
  type FindingSeverity,
  type FindingStatus,
  type FindingSummary,
  type ProjectSummary,
  type SecurityPointSummary,
  type SecurityStreamAction,
  type SecurityStreamEntity,
} from "#shared/contract.ts";
import {
  NotFoundError,
  ValidationError,
  type FindingRecord,
  type ProjectRecord,
  type SecurityPointRecord,
  type SecurityRepository,
  type SubmoduleRecord,
} from "#infrastructure/repository.ts";
import type { SecurityEventBus } from "#server/event-bus.ts";
import type { FetchFindingMentions } from "#server/mentions.ts";
import {
  buildFindingDetail,
  buildFindingSummary,
  buildPointSummary,
  buildProjectSummary,
  indexOpenFindingSeveritiesByPoint,
} from "#server/read-model.ts";

export type ServiceDeps = {
  readonly repository: SecurityRepository;
  readonly bus: SecurityEventBus;
  readonly clock: () => Date;
  readonly newId: () => string;
  readonly fetchFindingMentions?: FetchFindingMentions | undefined;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function titleFromSlug(slug: string): string {
  return slug
    .split("-")
    .filter((segment) => segment !== "")
    .map((segment) => `${segment.slice(0, 1).toUpperCase()}${segment.slice(1)}`)
    .join(" ");
}

export function publishEvent(
  deps: ServiceDeps,
  event: {
    readonly entity: SecurityStreamEntity;
    readonly action: SecurityStreamAction;
    readonly projectSlug: string;
    readonly id?: string;
    readonly identifier?: string;
  },
): void {
  deps.bus.publish({
    entity: event.entity,
    action: event.action,
    projectSlug: event.projectSlug,
    ...(event.id === undefined ? {} : { id: event.id }),
    ...(event.identifier === undefined ? {} : { identifier: event.identifier }),
    at: deps.clock().toISOString(),
  });
}

export async function recordActor(
  deps: ServiceDeps,
  actor: ActorInput,
  now: Date,
): Promise<string> {
  const saved = await deps.repository.upsertActor(actor, now);
  return saved.id;
}

export async function requireProject(
  repository: SecurityRepository,
  slug: string,
): Promise<ProjectRecord> {
  const project = await repository.findProjectBySlug(slug);
  if (project === null) throw new NotFoundError(`Project "${slug}" not found`);
  return project;
}

export async function requireProjectById(
  repository: SecurityRepository,
  id: string,
): Promise<ProjectRecord> {
  const project = await repository.findProjectById(id);
  if (project === null) throw new NotFoundError(`Project ${id} not found`);
  return project;
}

export async function resolveOptionalSubmoduleId(
  deps: ServiceDeps,
  projectId: string,
  submoduleSlug: string | null | undefined,
): Promise<string | null | undefined> {
  if (submoduleSlug === undefined) return undefined;
  if (submoduleSlug === null) return null;
  const sub = await deps.repository.findSubmoduleBySlug(
    projectId,
    submoduleSlug,
  );
  if (sub === null) {
    throw new NotFoundError(`Submodule "${submoduleSlug}" not found`);
  }
  return sub.id;
}

export async function requireFindingByRef(
  repository: SecurityRepository,
  ref: string,
): Promise<FindingRecord> {
  const trimmed = ref.trim();
  const parsedNumber = parseFindingNumber(trimmed);
  const finding =
    parsedNumber === null
      ? UUID_PATTERN.test(trimmed)
        ? await repository.findFindingById(trimmed)
        : null
      : await repository.findFindingByNumber(parsedNumber);
  if (finding === null)
    throw new NotFoundError(`Finding "${trimmed}" not found`);
  return finding;
}

export async function loadProjectSummary(
  repository: SecurityRepository,
  project: ProjectRecord,
): Promise<ProjectSummary> {
  const [submodules, points, findings, scans, learnings] = await Promise.all([
    repository.listSubmodules(project.id),
    repository.listPoints({ projectId: project.id }),
    repository.listFindings({ projectId: project.id }),
    repository.listScans(project.id),
    repository.listLearnings({ projectId: project.id }),
  ]);
  return buildProjectSummary({
    project,
    submodules,
    points,
    findings,
    scans,
    learnings,
  });
}

export async function hydratePointSummaries(
  repository: SecurityRepository,
  project: ProjectRecord,
  points: readonly SecurityPointRecord[],
): Promise<SecurityPointSummary[]> {
  if (points.length === 0) return [];
  const actorIds = points.flatMap((point) =>
    point.verifiedByActorId === null ? [] : [point.verifiedByActorId],
  );
  const [submodules, findings, actors] = await Promise.all([
    repository.listSubmodules(project.id),
    repository.listFindings({ projectId: project.id }),
    repository.actorsById(actorIds),
  ]);
  const submodulesById = new Map(submodules.map((sub) => [sub.id, sub]));
  const openSeveritiesByPoint = indexOpenFindingSeveritiesByPoint(findings);
  return points.map((point) =>
    buildPointSummary({
      point,
      projectSlug: project.slug,
      submodule: submodulesById.get(point.submoduleId),
      actors,
      openSeverities: openSeveritiesByPoint.get(point.id) ?? [],
    }),
  );
}

export async function hydrateFindingSummaries(
  repository: SecurityRepository,
  findings: readonly FindingRecord[],
): Promise<FindingSummary[]> {
  if (findings.length === 0) return [];
  const projectIds = [...new Set(findings.map((finding) => finding.projectId))];
  const actorIds = findings.flatMap((finding) => {
    const ids: string[] = [];
    if (finding.createdByActorId !== null) ids.push(finding.createdByActorId);
    if (finding.updatedByActorId !== null) ids.push(finding.updatedByActorId);
    return ids;
  });
  const [projects, actors, submoduleLists] = await Promise.all([
    Promise.all(projectIds.map((id) => repository.findProjectById(id))),
    repository.actorsById(actorIds),
    Promise.all(projectIds.map((id) => repository.listSubmodules(id))),
  ]);
  const projectsById = new Map<string, ProjectRecord>();
  for (const project of projects) {
    if (project !== null) projectsById.set(project.id, project);
  }
  const submodulesById = new Map<string, SubmoduleRecord>();
  for (const list of submoduleLists) {
    for (const sub of list) submodulesById.set(sub.id, sub);
  }
  return findings.map((finding) =>
    buildFindingSummary({
      finding,
      projectSlug: projectsById.get(finding.projectId)?.slug ?? "unknown",
      submodule:
        finding.submoduleId === null
          ? undefined
          : submodulesById.get(finding.submoduleId),
      actors,
    }),
  );
}

export async function hydrateFindingDetail(
  repository: SecurityRepository,
  finding: FindingRecord,
): Promise<FindingDetail> {
  const project = await requireProjectById(repository, finding.projectId);
  const actorIds: string[] = [];
  if (finding.createdByActorId !== null)
    actorIds.push(finding.createdByActorId);
  if (finding.updatedByActorId !== null)
    actorIds.push(finding.updatedByActorId);
  const [submodule, actors, linkedPoints] = await Promise.all([
    finding.submoduleId === null
      ? Promise.resolve(null)
      : repository.findSubmoduleById(finding.submoduleId),
    repository.actorsById(actorIds),
    repository.findPointsByIds(finding.pointIds),
  ]);
  const hydratedPoints = await hydratePointSummaries(
    repository,
    project,
    linkedPoints,
  );
  return buildFindingDetail({
    finding,
    projectSlug: project.slug,
    submodule: submodule ?? undefined,
    actors,
    points: hydratedPoints,
  });
}

export async function validateProjectPoints(
  repository: SecurityRepository,
  projectId: string,
  pointIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(pointIds)];
  if (uniqueIds.length === 0) return;
  const points = await repository.findPointsByIds(uniqueIds);
  if (points.length !== uniqueIds.length) {
    throw new ValidationError(
      "One or more referenced security points do not exist",
    );
  }
  const foreign = points.find((point) => point.projectId !== projectId);
  if (foreign !== undefined) {
    throw new ValidationError(
      `Security point ${foreign.id} does not belong to this project`,
    );
  }
}

export function resolveStatusesFilter(
  status: FindingStatus | undefined,
  statuses: readonly FindingStatus[] | undefined,
  focusMode: boolean | undefined,
): FindingStatus[] | undefined {
  let result: FindingStatus[] | undefined;
  if (statuses !== undefined) result = [...statuses];
  else if (status !== undefined) result = [status];

  if (focusMode === true) {
    const focusStatuses: FindingStatus[] = ["open", "in_progress"];
    result =
      result === undefined
        ? focusStatuses
        : result.filter((item) => focusStatuses.includes(item));
  }
  return result;
}

export function resolveSeveritiesFilter(
  severity: FindingSeverity | undefined,
  severities: readonly FindingSeverity[] | undefined,
  focusMode: boolean | undefined,
): FindingSeverity[] | undefined {
  let result: FindingSeverity[] | undefined;
  if (severities !== undefined) result = [...severities];
  else if (severity !== undefined) result = [severity];

  if (focusMode === true) {
    const focusSeverities: FindingSeverity[] = ["critical", "high"];
    result =
      result === undefined
        ? focusSeverities
        : result.filter((item) => focusSeverities.includes(item));
  }
  return result;
}
