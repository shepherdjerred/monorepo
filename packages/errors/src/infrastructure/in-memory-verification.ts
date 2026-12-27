import type { StoredSourceMapRef } from "#domain/source-map.ts";
import {
  findInMemoryProject,
  type InMemoryStore,
} from "#infrastructure/in-memory-store.ts";
import type {
  RecordCheckInInput,
  RecordSelfTestInput,
  StoredCheckInRow,
  StoredSelfTestRow,
  StoredSourceMapRow,
  UpsertSourceMapInput,
} from "#infrastructure/repository-types.ts";
import type {
  AdminCheckInInput,
  CheckInItem,
  CheckInListQuery,
  CheckInListResponse,
  SelfTestListQuery,
  SelfTestListResponse,
  SelfTestVerificationItem,
  SourceMapListQuery,
  SourceMapListResponse,
  SourceMapSummary,
} from "#shared/verification-contract.ts";

function checkInKey(
  projectId: number,
  component: string,
  release: string,
  environment: string,
): string {
  return `${String(projectId)}\0${component}\0${release}\0${environment}`;
}

function sourceMapKey(
  projectId: number,
  release: string,
  fileUrl: string,
): string {
  return `${String(projectId)}\0${release}\0${fileUrl}`;
}

export function recordInMemoryCheckIn(
  store: InMemoryStore,
  input: RecordCheckInInput,
): CheckInItem | null {
  const project = store.projects.get(input.projectId);
  if (project === undefined) {
    return null;
  }
  const key = checkInKey(
    project.id,
    input.component,
    input.release,
    input.environment,
  );
  const existing = store.checkIns.get(key);
  const saved: StoredCheckInRow = {
    id: existing?.id ?? crypto.randomUUID(),
    projectId: project.id,
    component: input.component,
    release: input.release,
    environment: input.environment,
    checkedInAt: input.checkedInAt ?? store.urls.now(),
  };
  store.checkIns.set(key, saved);
  return {
    id: saved.id,
    projectId: saved.projectId,
    projectSlug: project.slug,
    component: saved.component,
    release: saved.release,
    environment: saved.environment,
    checkedInAt: saved.checkedInAt.toISOString(),
  };
}

export function recordInMemoryCheckInByProjectRef(
  store: InMemoryStore,
  input: AdminCheckInInput,
): CheckInItem | null {
  const project = findInMemoryProject(store, input.project);
  if (project === null) {
    return null;
  }
  return recordInMemoryCheckIn(store, {
    projectId: project.id,
    component: input.component,
    release: input.release,
    environment: input.environment,
    checkedInAt:
      input.checkedInAt === undefined ? undefined : new Date(input.checkedInAt),
  });
}

function filterVerificationRows<
  T extends {
    readonly projectId: number;
    readonly component: string;
    readonly release: string;
    readonly environment: string;
  },
>(store: InMemoryStore, rows: Iterable<T>, query: CheckInListQuery): T[] {
  let projectId: number | undefined;
  if (query.project !== undefined) {
    const project = findInMemoryProject(store, query.project);
    if (project === null) {
      return [];
    }
    projectId = project.id;
  }
  return [...rows].filter(
    (row) =>
      (projectId === undefined || row.projectId === projectId) &&
      (query.component === undefined || row.component === query.component) &&
      (query.release === undefined || row.release === query.release) &&
      (query.environment === undefined ||
        row.environment === query.environment),
  );
}

export function listInMemoryCheckIns(
  store: InMemoryStore,
  query: CheckInListQuery,
): CheckInListResponse {
  const rows = filterVerificationRows(
    store,
    store.checkIns.values(),
    query,
  ).sort((a, b) => b.checkedInAt.getTime() - a.checkedInAt.getTime());

  return {
    items: rows.flatMap((row) => {
      const project = store.projects.get(row.projectId);
      return project === undefined
        ? []
        : [
            {
              id: row.id,
              projectId: row.projectId,
              projectSlug: project.slug,
              component: row.component,
              release: row.release,
              environment: row.environment,
              checkedInAt: row.checkedInAt.toISOString(),
            },
          ];
    }),
  };
}

export function recordInMemorySelfTest(
  store: InMemoryStore,
  input: RecordSelfTestInput,
): SelfTestVerificationItem | null {
  const project = store.projects.get(input.projectId);
  if (project === undefined) {
    return null;
  }
  const key = checkInKey(
    project.id,
    input.component,
    input.release,
    input.environment,
  );
  const existing = store.selfTests.get(key);
  const saved: StoredSelfTestRow = {
    id: existing?.id ?? crypto.randomUUID(),
    projectId: project.id,
    eventId: input.eventId,
    component: input.component,
    release: input.release,
    environment: input.environment,
    receivedFields: input.receivedFields,
    verifiedAt: input.verifiedAt ?? store.urls.now(),
  };
  store.selfTests.set(key, saved);
  return {
    id: saved.id,
    projectId: saved.projectId,
    projectSlug: project.slug,
    eventId: saved.eventId,
    component: saved.component,
    release: saved.release,
    environment: saved.environment,
    receivedFields: saved.receivedFields,
    verifiedAt: saved.verifiedAt.toISOString(),
  };
}

export function listInMemorySelfTests(
  store: InMemoryStore,
  query: SelfTestListQuery,
): SelfTestListResponse {
  const rows = filterVerificationRows(
    store,
    store.selfTests.values(),
    query,
  ).sort((a, b) => b.verifiedAt.getTime() - a.verifiedAt.getTime());

  return {
    items: rows.flatMap((row) => {
      const project = store.projects.get(row.projectId);
      return project === undefined
        ? []
        : [
            {
              id: row.id,
              projectId: row.projectId,
              projectSlug: project.slug,
              eventId: row.eventId,
              component: row.component,
              release: row.release,
              environment: row.environment,
              receivedFields: row.receivedFields,
              verifiedAt: row.verifiedAt.toISOString(),
            },
          ];
    }),
  };
}

export function upsertInMemorySourceMap(
  store: InMemoryStore,
  input: UpsertSourceMapInput,
): SourceMapSummary | null {
  const project = findInMemoryProject(store, input.project);
  if (project === null) {
    return null;
  }
  const key = sourceMapKey(project.id, input.release, input.fileUrl);
  const existing = store.sourceMaps.get(key);
  const saved: StoredSourceMapRow = {
    id: existing?.id ?? crypto.randomUUID(),
    projectId: project.id,
    release: input.release,
    fileUrl: input.fileUrl,
    mapJson: input.mapJson,
    sizeBytes: input.sizeBytes,
    updatedAt: store.urls.now(),
  };
  store.sourceMaps.set(key, saved);
  return {
    id: saved.id,
    projectId: saved.projectId,
    projectSlug: project.slug,
    release: saved.release,
    fileUrl: saved.fileUrl,
    sizeBytes: saved.sizeBytes,
    updatedAt: saved.updatedAt.toISOString(),
  };
}

export function listInMemorySourceMaps(
  store: InMemoryStore,
  query: SourceMapListQuery,
): SourceMapListResponse {
  let projectId: number | undefined;
  if (query.project !== undefined) {
    const project = findInMemoryProject(store, query.project);
    if (project === null) {
      return { items: [] };
    }
    projectId = project.id;
  }
  const rows = [...store.sourceMaps.values()]
    .filter(
      (row) =>
        (projectId === undefined || row.projectId === projectId) &&
        (query.release === undefined || row.release === query.release),
    )
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

  return {
    items: rows.flatMap((row) => {
      const project = store.projects.get(row.projectId);
      return project === undefined
        ? []
        : [
            {
              id: row.id,
              projectId: row.projectId,
              projectSlug: project.slug,
              release: row.release,
              fileUrl: row.fileUrl,
              sizeBytes: row.sizeBytes,
              updatedAt: row.updatedAt.toISOString(),
            },
          ];
    }),
  };
}

export function getInMemorySourceMapsForRelease(
  store: InMemoryStore,
  projectId: number,
  release: string,
): StoredSourceMapRef[] {
  const result: StoredSourceMapRef[] = [];
  for (const row of store.sourceMaps.values()) {
    if (row.projectId === projectId && row.release === release) {
      result.push({ fileUrl: row.fileUrl, mapJson: row.mapJson });
    }
  }
  return result;
}

export function createInMemoryVerificationRepository(store: InMemoryStore) {
  return {
    recordCheckIn: (input: RecordCheckInInput) =>
      Promise.resolve(recordInMemoryCheckIn(store, input)),
    recordCheckInByProjectRef: (input: AdminCheckInInput) =>
      Promise.resolve(recordInMemoryCheckInByProjectRef(store, input)),
    listCheckIns: (query: CheckInListQuery) =>
      Promise.resolve(listInMemoryCheckIns(store, query)),
    recordSelfTest: (input: RecordSelfTestInput) =>
      Promise.resolve(recordInMemorySelfTest(store, input)),
    listSelfTests: (query: SelfTestListQuery) =>
      Promise.resolve(listInMemorySelfTests(store, query)),
    upsertSourceMap: (input: UpsertSourceMapInput) =>
      Promise.resolve(upsertInMemorySourceMap(store, input)),
    listSourceMaps: (query: SourceMapListQuery) =>
      Promise.resolve(listInMemorySourceMaps(store, query)),
    getSourceMapsForRelease: (projectId: number, release: string) =>
      Promise.resolve(
        getInMemorySourceMapsForRelease(store, projectId, release),
      ),
  };
}
