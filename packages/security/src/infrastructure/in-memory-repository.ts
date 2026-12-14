import { createInMemoryFindingsAndRecords } from "#infrastructure/in-memory-findings.ts";
import {
  createInMemorySecurityStore,
  deletePointFromStore,
  deleteProjectFromStore,
  deleteSubmoduleFromStore,
} from "#infrastructure/in-memory-state.ts";
import {
  NotFoundError,
  type ActorRecord,
  type ListPointsFilter,
  type PointConnectionRecord,
  type ProjectRecord,
  type SecurityPointRecord,
  type SecurityRepository,
  type SubmoduleRecord,
  type UpsertPointData,
} from "#infrastructure/repository.ts";
import {
  appendStaleReason,
  buildNewPointBase,
  buildNewSubmoduleFields,
} from "#infrastructure/repository-helpers.ts";

function matchesPointFilter(
  point: SecurityPointRecord,
  filter: ListPointsFilter,
): boolean {
  if (point.projectId !== filter.projectId) return false;
  if (
    filter.submoduleId !== undefined &&
    point.submoduleId !== filter.submoduleId
  )
    return false;
  if (filter.lane !== undefined && point.lane !== filter.lane) return false;
  if (filter.status !== undefined && point.status !== filter.status)
    return false;
  const search = filter.search?.trim().toLowerCase();
  if (search !== undefined && search !== "") {
    const haystack = [
      point.title,
      point.key,
      point.filePath,
      point.symbol ?? "",
      point.description,
    ]
      .join("\n")
      .toLowerCase();
    if (!haystack.includes(search)) return false;
  }
  return true;
}

function createPointRecord(item: UpsertPointData): SecurityPointRecord {
  return {
    ...buildNewPointBase(item),
    metadata: item.metadata ?? null,
  };
}

function patchPointRecord(
  existing: SecurityPointRecord,
  item: UpsertPointData,
): SecurityPointRecord {
  return {
    ...existing,
    submoduleId: item.submoduleId,
    lane: item.lane,
    title: item.title,
    filePath: item.filePath,
    description: item.description ?? existing.description,
    symbol: item.symbol === undefined ? existing.symbol : item.symbol,
    lineStart:
      item.lineStart === undefined ? existing.lineStart : item.lineStart,
    lineEnd: item.lineEnd === undefined ? existing.lineEnd : item.lineEnd,
    status: item.status ?? existing.status,
    verifiedCommit:
      item.verifiedCommit === undefined
        ? existing.verifiedCommit
        : item.verifiedCommit,
    verifiedAt:
      item.verifiedAt === undefined ? existing.verifiedAt : item.verifiedAt,
    verifiedByActorId:
      item.verifiedByActorId === undefined
        ? existing.verifiedByActorId
        : item.verifiedByActorId,
    notes: item.notes ?? existing.notes,
    metadata: item.metadata === undefined ? existing.metadata : item.metadata,
    updatedAt: item.now,
  };
}

export function createInMemorySecurityRepository(): SecurityRepository {
  const store = createInMemorySecurityStore();
  const findingsAndRecords = createInMemoryFindingsAndRecords(store);

  const findPointByProjectKey = (
    projectId: string,
    key: string,
  ): SecurityPointRecord | undefined => {
    for (const point of store.points.values()) {
      if (point.projectId === projectId && point.key === key) return point;
    }
    return undefined;
  };

  return {
    ...findingsAndRecords,

    ping: () => Promise.resolve(true),

    close: () => Promise.resolve(),

    upsertActor: (input, now) => {
      const existingId = store.actorsByKey.get(input.key);
      if (existingId !== undefined) {
        const existing = store.actors.get(existingId);
        if (existing !== undefined) {
          const updated: ActorRecord = {
            ...existing,
            kind: input.kind,
            name: input.name,
            metadata: input.metadata ?? existing.metadata,
            lastSeenAt: now,
          };
          store.actors.set(existingId, updated);
          return Promise.resolve(updated);
        }
      }
      const created: ActorRecord = {
        id: crypto.randomUUID(),
        key: input.key,
        kind: input.kind,
        name: input.name,
        metadata: input.metadata ?? null,
        lastSeenAt: now,
      };
      store.actors.set(created.id, created);
      store.actorsByKey.set(created.key, created.id);
      return Promise.resolve(created);
    },

    actorsById: (ids) => {
      const result = new Map<string, ActorRecord>();
      for (const id of ids) {
        const actor = store.actors.get(id);
        if (actor !== undefined) result.set(id, actor);
      }
      return Promise.resolve(result);
    },

    listProjects: () =>
      Promise.resolve(
        [...store.projects.values()].sort(
          (left, right) =>
            left.name.localeCompare(right.name) ||
            left.slug.localeCompare(right.slug),
        ),
      ),

    findProjectBySlug: (slug) => {
      for (const project of store.projects.values()) {
        if (project.slug === slug) return Promise.resolve(project);
      }
      return Promise.resolve(null);
    },

    findProjectById: (id) => Promise.resolve(store.projects.get(id) ?? null),

    upsertProject: (data) => {
      let existing: ProjectRecord | undefined;
      for (const project of store.projects.values()) {
        if (project.slug === data.slug) {
          existing = project;
          break;
        }
      }
      if (existing !== undefined) {
        const updated: ProjectRecord = {
          ...existing,
          name: data.name,
          repoUrl: data.repoUrl === undefined ? existing.repoUrl : data.repoUrl,
          defaultBranch: data.defaultBranch ?? existing.defaultBranch,
          description: data.description ?? existing.description,
          updatedAt: data.now,
        };
        store.projects.set(updated.id, updated);
        return Promise.resolve(updated);
      }
      const created: ProjectRecord = {
        id: data.id,
        slug: data.slug,
        name: data.name,
        repoUrl: data.repoUrl ?? null,
        defaultBranch: data.defaultBranch ?? "main",
        description: data.description ?? "",
        createdAt: data.now,
        updatedAt: data.now,
      };
      store.projects.set(created.id, created);
      return Promise.resolve(created);
    },

    deleteProject: (id) => {
      if (!store.projects.has(id))
        return Promise.reject(new NotFoundError(`Project ${id} not found`));
      deleteProjectFromStore(store, id);
      return Promise.resolve();
    },

    listSubmodules: (projectId) =>
      Promise.resolve(
        [...store.submodules.values()]
          .filter((submodule) => submodule.projectId === projectId)
          .sort(
            (left, right) =>
              left.sortOrder - right.sortOrder ||
              left.slug.localeCompare(right.slug),
          ),
      ),

    findSubmoduleBySlug: (projectId, slug) => {
      for (const submodule of store.submodules.values()) {
        if (submodule.projectId === projectId && submodule.slug === slug)
          return Promise.resolve(submodule);
      }
      return Promise.resolve(null);
    },

    findSubmoduleById: (id) =>
      Promise.resolve(store.submodules.get(id) ?? null),

    upsertSubmodule: (data) => {
      let existing: SubmoduleRecord | undefined;
      for (const submodule of store.submodules.values()) {
        if (
          submodule.projectId === data.projectId &&
          submodule.slug === data.slug
        ) {
          existing = submodule;
          break;
        }
      }
      if (existing !== undefined) {
        const updated: SubmoduleRecord = {
          ...existing,
          name: data.name,
          description: data.description ?? existing.description,
          exposure: data.exposure ?? existing.exposure,
          pathGlobs:
            data.pathGlobs === undefined
              ? existing.pathGlobs
              : [...data.pathGlobs],
          sortOrder: data.sortOrder ?? existing.sortOrder,
          updatedAt: data.now,
        };
        store.submodules.set(updated.id, updated);
        return Promise.resolve(updated);
      }
      const created: SubmoduleRecord = buildNewSubmoduleFields(data);
      store.submodules.set(created.id, created);
      return Promise.resolve(created);
    },

    deleteSubmodule: (id) => {
      if (!store.submodules.has(id))
        return Promise.reject(new NotFoundError(`Submodule ${id} not found`));
      deleteSubmoduleFromStore(store, id);
      return Promise.resolve();
    },

    listPoints: (filter) => {
      const results = [...store.points.values()]
        .filter((point) => matchesPointFilter(point, filter))
        .sort(
          (left, right) =>
            left.filePath.localeCompare(right.filePath) ||
            left.title.localeCompare(right.title) ||
            left.key.localeCompare(right.key),
        );
      return Promise.resolve(
        filter.limit === undefined ? results : results.slice(0, filter.limit),
      );
    },

    findPointById: (id) => Promise.resolve(store.points.get(id) ?? null),

    findPointsByIds: (ids) => {
      const seen = new Set(ids);
      const results: SecurityPointRecord[] = [];
      for (const id of seen) {
        const point = store.points.get(id);
        if (point !== undefined) results.push(point);
      }
      return Promise.resolve(results);
    },

    upsertPoints: (items) => {
      const results: SecurityPointRecord[] = [];
      for (const item of items) {
        const existing = findPointByProjectKey(item.projectId, item.key);
        const saved =
          existing === undefined
            ? createPointRecord(item)
            : patchPointRecord(existing, item);
        store.points.set(saved.id, saved);
        results.push(saved);
      }
      return Promise.resolve(results);
    },

    markPointsStale: (pointIds, now, reason) => {
      const updatedIds: string[] = [];
      for (const id of new Set(pointIds)) {
        const existing = store.points.get(id);
        if (existing === undefined) continue;
        store.points.set(id, {
          ...existing,
          status: "stale",
          notes: appendStaleReason(existing.notes, reason),
          updatedAt: now,
        });
        updatedIds.push(id);
      }
      return Promise.resolve(updatedIds);
    },

    deletePoint: (id) => {
      if (!store.points.has(id))
        return Promise.reject(
          new NotFoundError(`Security point ${id} not found`),
        );
      deletePointFromStore(store, id);
      return Promise.resolve();
    },

    listConnectionsForPoint: (pointId) =>
      Promise.resolve(
        [...store.connections.values()]
          .filter(
            (conn) =>
              conn.fromPointId === pointId || conn.toPointId === pointId,
          )
          .sort(
            (left, right) =>
              left.createdAt.getTime() - right.createdAt.getTime() ||
              left.id.localeCompare(right.id),
          ),
      ),

    findConnectionById: (id) =>
      Promise.resolve(store.connections.get(id) ?? null),

    upsertConnection: (data) => {
      let existing: PointConnectionRecord | undefined;
      for (const conn of store.connections.values()) {
        if (
          conn.fromPointId === data.fromPointId &&
          conn.toPointId === data.toPointId &&
          conn.relation === data.relation
        ) {
          existing = conn;
          break;
        }
      }
      if (existing !== undefined) {
        const updated: PointConnectionRecord = {
          ...existing,
          note: data.note,
        };
        store.connections.set(updated.id, updated);
        return Promise.resolve(updated);
      }
      const created: PointConnectionRecord = {
        id: data.id,
        projectId: data.projectId,
        fromPointId: data.fromPointId,
        toPointId: data.toPointId,
        relation: data.relation,
        note: data.note,
        createdAt: data.now,
      };
      store.connections.set(created.id, created);
      return Promise.resolve(created);
    },

    deleteConnection: (id) => {
      if (!store.connections.delete(id))
        return Promise.reject(
          new NotFoundError(`Point connection ${id} not found`),
        );
      return Promise.resolve();
    },
  };
}
