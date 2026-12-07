import type {
  ActorRecord,
  FindingRecord,
  LearningRecord,
  PointConnectionRecord,
  ProjectRecord,
  ScanRecord,
  SecurityPointRecord,
  SubmoduleRecord,
} from "#infrastructure/repository.ts";

export type InMemorySecurityStore = {
  readonly actors: Map<string, ActorRecord>;
  readonly actorsByKey: Map<string, string>;
  readonly projects: Map<string, ProjectRecord>;
  readonly submodules: Map<string, SubmoduleRecord>;
  readonly points: Map<string, SecurityPointRecord>;
  readonly connections: Map<string, PointConnectionRecord>;
  readonly findings: Map<string, FindingRecord>;
  readonly scans: Map<string, ScanRecord>;
  readonly learnings: Map<string, LearningRecord>;
  nextFindingNumber: number;
};

export function createInMemorySecurityStore(): InMemorySecurityStore {
  return {
    actors: new Map(),
    actorsByKey: new Map(),
    projects: new Map(),
    submodules: new Map(),
    points: new Map(),
    connections: new Map(),
    findings: new Map(),
    scans: new Map(),
    learnings: new Map(),
    nextFindingNumber: 1,
  };
}

export function deletePointFromStore(
  store: InMemorySecurityStore,
  pointId: string,
): void {
  store.points.delete(pointId);
  for (const [id, conn] of store.connections) {
    if (conn.fromPointId === pointId || conn.toPointId === pointId) {
      store.connections.delete(id);
    }
  }
  for (const [id, finding] of store.findings) {
    if (finding.pointIds.includes(pointId)) {
      store.findings.set(id, {
        ...finding,
        pointIds: finding.pointIds.filter((pid) => pid !== pointId),
      });
    }
  }
}

export function deleteSubmoduleFromStore(
  store: InMemorySecurityStore,
  submoduleId: string,
): void {
  store.submodules.delete(submoduleId);
  const pointIds = [...store.points.values()]
    .filter((point) => point.submoduleId === submoduleId)
    .map((point) => point.id);
  for (const pointId of pointIds) {
    deletePointFromStore(store, pointId);
  }
  for (const [id, finding] of store.findings) {
    if (finding.submoduleId === submoduleId) {
      store.findings.set(id, { ...finding, submoduleId: null });
    }
  }
  for (const [id, learning] of store.learnings) {
    if (learning.submoduleId === submoduleId) {
      store.learnings.set(id, { ...learning, submoduleId: null });
    }
  }
}

function deleteByProject<T extends { readonly projectId: string }>(
  map: Map<string, T>,
  projectId: string,
): void {
  for (const [id, row] of map) {
    if (row.projectId === projectId) map.delete(id);
  }
}

export function deleteProjectFromStore(
  store: InMemorySecurityStore,
  projectId: string,
): void {
  store.projects.delete(projectId);
  deleteByProject(store.submodules, projectId);
  deleteByProject(store.points, projectId);
  deleteByProject(store.connections, projectId);
  deleteByProject(store.findings, projectId);
  deleteByProject(store.scans, projectId);
  deleteByProject(store.learnings, projectId);
}
