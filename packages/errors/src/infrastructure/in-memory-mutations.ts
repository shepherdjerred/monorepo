import {
  findInMemoryProject,
  upsertInMemoryRelease,
  type InMemoryStore,
} from "#infrastructure/in-memory-store.ts";
import { computeAggregatesByProject } from "#infrastructure/repository-aggregates.ts";
import {
  EMPTY_PROJECT_AGGREGATES,
  findIssueInMap,
  generatePublicKey,
  resolveNextReleaseValue,
  slugifyProjectName,
  toIssueListItem,
  toProjectSummary,
  type StoredIssueRow,
  type StoredProjectRow,
} from "#infrastructure/repository-helpers.ts";
import type {
  ImportedIssueInput,
  ImportedProjectInput,
  UpdateIssueStateResult,
} from "#infrastructure/repository-types.ts";
import {
  findCanonicalProjectConflicts,
  type CanonicalProjectSeed,
} from "#infrastructure/seed-projects.ts";
import { DEFAULT_RETENTION_MAX_EVENTS } from "#shared/contract.ts";
import type {
  BulkUpdateIssuesInput,
  BulkUpdateIssuesResponse,
  CreateProjectInput,
  CreateReleaseInput,
  IssueListItem,
  ProjectSummary,
  ReleaseItem,
  UpdateIssueStateInput,
  UpdateProjectInput,
} from "#shared/contract.ts";

export function seedInMemoryCanonicalProjects(
  store: InMemoryStore,
  seeds: readonly CanonicalProjectSeed[],
): { inserted: number; conflicts: CanonicalProjectSeed[] } {
  const candidates: Pick<CanonicalProjectSeed, "id" | "slug" | "publicKey">[] =
    [...store.projects.values()];
  for (const seed of seeds) {
    if (
      !candidates.some(
        (project) =>
          project.id === seed.id ||
          project.slug === seed.slug ||
          project.publicKey === seed.publicKey,
      )
    ) {
      candidates.push(seed);
    }
  }
  const conflicts = findCanonicalProjectConflicts(seeds, candidates);
  let inserted = 0;
  const now = store.urls.now();
  for (const seed of seeds) {
    const slugExists = [...store.projects.values()].some(
      (p) => p.slug === seed.slug || p.publicKey === seed.publicKey,
    );
    if (!slugExists && !store.projects.has(seed.id)) {
      store.projects.set(seed.id, {
        id: seed.id,
        slug: seed.slug,
        name: seed.name,
        publicKey: seed.publicKey,
        digestedEventCount: 0n,
        storedEventCount: 0,
        alertOnNewIssue: true,
        alertOnRegression: true,
        retentionMaxEvents: DEFAULT_RETENTION_MAX_EVENTS,
        createdAt: now,
      });
      inserted += 1;
    }
    if (seed.id >= store.nextProjectId) {
      store.nextProjectId = seed.id + 1;
    }
  }
  return { inserted, conflicts };
}

export function createInMemoryProject(
  store: InMemoryStore,
  input: CreateProjectInput,
): ProjectSummary {
  const baseSlug = input.slug ?? slugifyProjectName(input.name);
  let candidateSlug = baseSlug;
  let suffix = 2;
  while (findInMemoryProject(store, candidateSlug) !== null) {
    candidateSlug = `${baseSlug.slice(0, 45)}-${String(suffix)}`;
    suffix += 1;
  }
  const id = store.nextProjectId;
  store.nextProjectId += 1;
  const created: StoredProjectRow = {
    id,
    slug: candidateSlug,
    name: input.name,
    publicKey: generatePublicKey(),
    digestedEventCount: 0n,
    storedEventCount: 0,
    alertOnNewIssue: input.alertOnNewIssue,
    alertOnRegression: input.alertOnRegression,
    retentionMaxEvents: input.retentionMaxEvents,
    createdAt: store.urls.now(),
  };
  store.projects.set(id, created);
  return toProjectSummary(created, EMPTY_PROJECT_AGGREGATES, store.urls);
}

export function updateInMemoryProject(
  store: InMemoryStore,
  idOrSlug: string | number,
  input: UpdateProjectInput,
): ProjectSummary | null {
  const existing = findInMemoryProject(store, idOrSlug);
  if (existing === null) {
    return null;
  }
  const updated: StoredProjectRow = {
    ...existing,
    name: input.name ?? existing.name,
    alertOnNewIssue: input.alertOnNewIssue ?? existing.alertOnNewIssue,
    alertOnRegression: input.alertOnRegression ?? existing.alertOnRegression,
    retentionMaxEvents: input.retentionMaxEvents ?? existing.retentionMaxEvents,
  };
  store.projects.set(updated.id, updated);
  const projectIssues = [...store.issues.values()].filter(
    (i) => i.projectId === updated.id,
  );
  const aggregates = computeAggregatesByProject(
    [updated],
    projectIssues,
    store.urls.now(),
  );
  return toProjectSummary(
    updated,
    aggregates.get(updated.id) ?? EMPTY_PROJECT_AGGREGATES,
    store.urls,
  );
}

export function updateInMemoryIssueState(
  store: InMemoryStore,
  id: string,
  input: UpdateIssueStateInput,
): UpdateIssueStateResult {
  const current = findIssueInMap(store.issues, id);
  if (current === null) {
    return { status: "not_found" };
  }
  const project = store.projects.get(current.projectId);
  if (project === undefined) {
    return { status: "not_found" };
  }
  if (
    input.expectedRevision !== undefined &&
    current.revision !== input.expectedRevision
  ) {
    return { status: "conflict", current: toIssueListItem(current, project) };
  }
  const updated: StoredIssueRow = {
    ...current,
    state: input.state,
    resolvedInRelease: resolveNextReleaseValue(
      input.state,
      input.resolvedInRelease,
      current.lastRelease,
    ),
    revision: current.revision + 1,
  };
  store.issues.set(current.id, updated);
  return { status: "ok", issue: toIssueListItem(updated, project) };
}

export function bulkUpdateInMemoryIssues(
  store: InMemoryStore,
  input: BulkUpdateIssuesInput,
): BulkUpdateIssuesResponse {
  const items: IssueListItem[] = [];
  const seenIds = new Set<string>();
  for (const ref of input.ids) {
    const issue = findIssueInMap(store.issues, ref);
    const project =
      issue === null || seenIds.has(issue.id)
        ? undefined
        : store.projects.get(issue.projectId);
    if (issue !== null && project !== undefined) {
      seenIds.add(issue.id);
      const updated: StoredIssueRow = {
        ...issue,
        state: input.state,
        resolvedInRelease: resolveNextReleaseValue(
          input.state,
          input.resolvedInRelease,
          issue.lastRelease,
        ),
        revision: issue.revision + 1,
      };
      store.issues.set(issue.id, updated);
      items.push(toIssueListItem(updated, project));
    }
  }
  return { updatedCount: items.length, items };
}

export function setInMemoryTrackerIssue(
  store: InMemoryStore,
  issueId: string,
  trackerIssueIdentifier: string,
): IssueListItem | null {
  const issue = findIssueInMap(store.issues, issueId);
  const project =
    issue === null ? undefined : store.projects.get(issue.projectId);
  if (issue === null || project === undefined) {
    return null;
  }
  const updated: StoredIssueRow = {
    ...issue,
    trackerIssueIdentifier,
    revision: issue.revision + 1,
  };
  store.issues.set(issue.id, updated);
  return toIssueListItem(updated, project);
}

export function createInMemoryRelease(
  store: InMemoryStore,
  input: CreateReleaseInput,
): ReleaseItem | null {
  const project = findInMemoryProject(store, input.project);
  if (project === null) {
    return null;
  }
  const releasedAt =
    input.releasedAt === undefined
      ? store.urls.now()
      : new Date(input.releasedAt);
  const saved = upsertInMemoryRelease(store, project.id, input.version, {
    releasedAt,
  });
  return {
    id: saved.id,
    projectId: saved.projectId,
    projectSlug: project.slug,
    version: saved.version,
    releasedAt: saved.releasedAt.toISOString(),
  };
}

export function upsertInMemoryImportedProject(
  store: InMemoryStore,
  input: ImportedProjectInput,
): void {
  const existing = store.projects.get(input.id);
  store.projects.set(input.id, {
    id: input.id,
    slug: existing?.slug ?? input.slug,
    name: input.name,
    publicKey: existing?.publicKey ?? input.publicKey,
    digestedEventCount: BigInt(input.digestedEventCount),
    storedEventCount: existing?.storedEventCount ?? input.storedEventCount,
    alertOnNewIssue: input.alertOnNewIssue,
    alertOnRegression: input.alertOnRegression,
    retentionMaxEvents:
      existing?.retentionMaxEvents ?? DEFAULT_RETENTION_MAX_EVENTS,
    createdAt: existing?.createdAt ?? store.urls.now(),
  });
  if (input.id >= store.nextProjectId) {
    store.nextProjectId = input.id + 1;
  }
}

export function upsertInMemoryImportedIssue(
  store: InMemoryStore,
  input: ImportedIssueInput,
): void {
  const legacyFp = `legacy:bugsink:${input.id}`;
  const existing = store.issues.get(input.id);
  const shared = {
    ...input,
    digestedEventCount: BigInt(input.digestedEventCount),
  };
  const row: StoredIssueRow =
    existing === undefined
      ? {
          ...shared,
          number: store.nextIssueNumber++,
          primaryFingerprint: legacyFp,
          resolvedInRelease: null,
          regressedCount: 0,
          lastRelease: null,
          lastAlertedAt: null,
          trackerIssueIdentifier: null,
          revision: 1,
        }
      : { ...existing, ...shared, storedEventCount: existing.storedEventCount };
  store.issues.set(input.id, row);
  store.fingerprints.set(`${String(input.projectId)}:${legacyFp}`, {
    projectId: input.projectId,
    fingerprint: legacyFp,
    issueId: input.id,
    createdAt: store.urls.now(),
  });
}

export function reconcileInMemoryImportedCounts(
  store: InMemoryStore,
  projectIds?: readonly number[],
): void {
  const filterSet =
    projectIds === undefined || projectIds.length === 0
      ? null
      : new Set(projectIds);
  for (const project of store.projects.values()) {
    if (filterSet !== null && !filterSet.has(project.id)) {
      continue;
    }
    const projectIssues = [...store.issues.values()].filter(
      (i) => i.projectId === project.id,
    );
    let projectStored = 0;
    let projectDigestedSum = 0n;
    for (const issue of projectIssues) {
      const issueEvents = [...store.events.values()]
        .filter((e) => e.issueId === issue.id)
        .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
      const latestRelease =
        issueEvents.find((e) => e.release !== null)?.release ??
        issue.lastRelease;
      projectStored += issueEvents.length;
      projectDigestedSum += issue.digestedEventCount;
      store.issues.set(issue.id, {
        ...issue,
        storedEventCount: issueEvents.length,
        lastRelease: latestRelease,
      });
    }
    store.projects.set(project.id, {
      ...project,
      storedEventCount: projectStored,
      digestedEventCount:
        project.digestedEventCount > projectDigestedSum
          ? project.digestedEventCount
          : projectDigestedSum,
    });
  }
}
