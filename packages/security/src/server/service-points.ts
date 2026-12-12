import type { z } from "zod";
import {
  normalizeFilePath,
  type ConnectPointsInputSchema,
  type DeletePointInputSchema,
  type DeleteResult,
  type DisconnectPointsInputSchema,
  type ListPointsInputSchema,
  type MarkPointsStaleInputSchema,
  type MarkPointsStaleResult,
  type PointConnectionSummary,
  type SecurityPointDetail,
  type SecurityPointSummary,
  type UpsertPointsInputSchema,
} from "#shared/contract.ts";
import { derivePointKey } from "#domain/keys.ts";
import { matchStalePoints } from "#domain/staleness.ts";
import {
  NotFoundError,
  ValidationError,
  type SecurityPointRecord,
  type SubmoduleRecord,
  type UpsertPointData,
} from "#infrastructure/repository.ts";
import {
  buildConnectionSummary,
  buildPointDetail,
} from "#server/read-model.ts";
import {
  hydrateFindingSummaries,
  hydratePointSummaries,
  publishEvent,
  recordActor,
  requireProject,
  requireProjectById,
  titleFromSlug,
  type ServiceDeps,
} from "#server/service-helpers.ts";

type ListPointsParsed = z.output<typeof ListPointsInputSchema>;
type UpsertPointsParsed = z.output<typeof UpsertPointsInputSchema>;
type MarkPointsStaleParsed = z.output<typeof MarkPointsStaleInputSchema>;
type DeletePointParsed = z.output<typeof DeletePointInputSchema>;
type ConnectPointsParsed = z.output<typeof ConnectPointsInputSchema>;
type DisconnectPointsParsed = z.output<typeof DisconnectPointsInputSchema>;

export type PointsService = {
  readonly listPoints: (
    input: ListPointsParsed,
  ) => Promise<SecurityPointSummary[]>;
  readonly getPoint: (id: string) => Promise<SecurityPointDetail>;
  readonly upsertPoints: (
    input: UpsertPointsParsed,
  ) => Promise<SecurityPointSummary[]>;
  readonly markPointsStale: (
    input: MarkPointsStaleParsed,
  ) => Promise<MarkPointsStaleResult>;
  readonly deletePoint: (input: DeletePointParsed) => Promise<DeleteResult>;
  readonly connectPoints: (
    input: ConnectPointsParsed,
  ) => Promise<PointConnectionSummary>;
  readonly disconnectPoints: (
    input: DisconnectPointsParsed,
  ) => Promise<DeleteResult>;
};

function buildUpsertPointItem(params: {
  readonly id: string;
  readonly projectId: string;
  readonly submoduleId: string;
  readonly item: UpsertPointsParsed["points"][number];
  readonly actorId: string;
  readonly now: Date;
}): UpsertPointData {
  const { item } = params;
  const filePath = normalizeFilePath(item.filePath);
  const key = item.key ?? derivePointKey(item.lane, filePath, item.symbol);
  const isVerified = item.status === "verified";
  return {
    id: params.id,
    projectId: params.projectId,
    submoduleId: params.submoduleId,
    key,
    lane: item.lane,
    title: item.title,
    ...(item.description === undefined
      ? {}
      : { description: item.description }),
    filePath,
    ...(item.symbol === undefined ? {} : { symbol: item.symbol }),
    ...(item.lineStart === undefined ? {} : { lineStart: item.lineStart }),
    ...(item.lineEnd === undefined ? {} : { lineEnd: item.lineEnd }),
    ...(item.status === undefined ? {} : { status: item.status }),
    ...(item.verifiedCommit === undefined
      ? {}
      : { verifiedCommit: item.verifiedCommit }),
    ...(isVerified
      ? { verifiedAt: params.now, verifiedByActorId: params.actorId }
      : {}),
    ...(item.notes === undefined ? {} : { notes: item.notes }),
    ...(item.metadata === undefined ? {} : { metadata: item.metadata }),
    now: params.now,
  };
}

export function createPointsService(deps: ServiceDeps): PointsService {
  const { repository, clock, newId } = deps;

  const ensureSubmodule = async (params: {
    readonly projectId: string;
    readonly cache: Map<string, SubmoduleRecord>;
    readonly slug: string;
    readonly name: string | undefined;
    readonly now: Date;
  }): Promise<SubmoduleRecord> => {
    const cached = params.cache.get(params.slug);
    if (cached !== undefined) return cached;
    const created = await repository.upsertSubmodule({
      id: newId(),
      projectId: params.projectId,
      slug: params.slug,
      name: params.name ?? titleFromSlug(params.slug),
      now: params.now,
    });
    params.cache.set(params.slug, created);
    return created;
  };

  return {
    listPoints: async (input) => {
      const project = await requireProject(repository, input.projectSlug);
      let submoduleId: string | undefined;
      if (input.submoduleSlug !== undefined) {
        const submodule = await repository.findSubmoduleBySlug(
          project.id,
          input.submoduleSlug,
        );
        if (submodule === null) return [];
        submoduleId = submodule.id;
      }
      const points = await repository.listPoints({
        projectId: project.id,
        ...(submoduleId === undefined ? {} : { submoduleId }),
        ...(input.lane === undefined ? {} : { lane: input.lane }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.search === undefined ? {} : { search: input.search }),
        limit: input.limit,
      });
      return hydratePointSummaries(repository, project, points);
    },

    getPoint: async (id) => {
      const point = await repository.findPointById(id);
      if (point === null)
        throw new NotFoundError(`Security point ${id} not found`);
      const project = await requireProjectById(repository, point.projectId);
      const [summaries, connections, allFindings] = await Promise.all([
        hydratePointSummaries(repository, project, [point]),
        repository.listConnectionsForPoint(point.id),
        repository.listFindings({ projectId: project.id }),
      ]);
      const summary = summaries[0];
      if (summary === undefined)
        throw new NotFoundError(`Security point ${id} not found`);

      const neighborIds = connections.flatMap((conn) => [
        conn.fromPointId,
        conn.toPointId,
      ]);
      const neighbors = await repository.findPointsByIds(neighborIds);
      const pointsById = new Map<string, SecurityPointRecord>(
        neighbors.map((neighbor) => [neighbor.id, neighbor]),
      );
      pointsById.set(point.id, point);

      const outgoing: PointConnectionSummary[] = [];
      const incoming: PointConnectionSummary[] = [];
      for (const conn of connections) {
        const fromPoint = pointsById.get(conn.fromPointId);
        const toPoint = pointsById.get(conn.toPointId);
        if (fromPoint === undefined || toPoint === undefined) continue;
        const built = buildConnectionSummary({
          connection: conn,
          fromPoint,
          toPoint,
        });
        if (conn.fromPointId === point.id) outgoing.push(built);
        if (conn.toPointId === point.id) incoming.push(built);
      }

      const linkedFindings = allFindings.filter((finding) =>
        finding.pointIds.includes(point.id),
      );
      const findingSummaries = await hydrateFindingSummaries(
        repository,
        linkedFindings,
      );
      return buildPointDetail({
        summary,
        outgoing,
        incoming,
        findings: findingSummaries,
      });
    },

    upsertPoints: async (input) => {
      const now = clock();
      const project = await requireProject(repository, input.projectSlug);
      const actorId = await recordActor(deps, input.actor, now);
      const existingSubmodules = await repository.listSubmodules(project.id);
      const submoduleCache = new Map(
        existingSubmodules.map((sub) => [sub.slug, sub]),
      );

      const items: UpsertPointData[] = [];
      for (const item of input.points) {
        const submodule = await ensureSubmodule({
          projectId: project.id,
          cache: submoduleCache,
          slug: item.submoduleSlug,
          name: item.submoduleName,
          now,
        });
        items.push(
          buildUpsertPointItem({
            id: newId(),
            projectId: project.id,
            submoduleId: submodule.id,
            item,
            actorId,
            now,
          }),
        );
      }

      const saved = await repository.upsertPoints(items);
      publishEvent(deps, {
        entity: "point",
        action: "upserted",
        projectSlug: project.slug,
      });
      return hydratePointSummaries(repository, project, saved);
    },

    markPointsStale: async (input) => {
      const now = clock();
      const project = await requireProject(repository, input.projectSlug);
      await recordActor(deps, input.actor, now);
      const projectPoints = await repository.listPoints({
        projectId: project.id,
      });
      const projectPointIds = new Set(projectPoints.map((point) => point.id));

      const targetIds = new Set<string>();
      for (const id of input.pointIds ?? []) {
        if (projectPointIds.has(id)) targetIds.add(id);
      }
      if (input.changedFiles !== undefined && input.changedFiles.length > 0) {
        for (const matched of matchStalePoints(
          projectPoints,
          input.changedFiles,
        )) {
          targetIds.add(matched.id);
        }
      }

      const updatedIds = await repository.markPointsStale(
        [...targetIds],
        now,
        input.reason,
      );
      if (updatedIds.length > 0) {
        publishEvent(deps, {
          entity: "point",
          action: "stale",
          projectSlug: project.slug,
        });
      }
      return { updatedCount: updatedIds.length, pointIds: updatedIds };
    },

    deletePoint: async (input) => {
      const now = clock();
      const point = await repository.findPointById(input.id);
      if (point === null)
        throw new NotFoundError(`Security point ${input.id} not found`);
      const project = await requireProjectById(repository, point.projectId);
      await recordActor(deps, input.actor, now);
      await repository.deletePoint(point.id);
      publishEvent(deps, {
        entity: "point",
        action: "deleted",
        projectSlug: project.slug,
        id: point.id,
      });
      return { deleted: true, id: point.id };
    },

    connectPoints: async (input) => {
      const now = clock();
      if (input.fromPointId === input.toPointId) {
        throw new ValidationError("Cannot connect a security point to itself");
      }
      const project = await requireProject(repository, input.projectSlug);
      await recordActor(deps, input.actor, now);
      const [fromPoint, toPoint] = await Promise.all([
        repository.findPointById(input.fromPointId),
        repository.findPointById(input.toPointId),
      ]);
      if (fromPoint === null)
        throw new NotFoundError(
          `Security point ${input.fromPointId} not found`,
        );
      if (toPoint === null)
        throw new NotFoundError(`Security point ${input.toPointId} not found`);
      if (
        fromPoint.projectId !== project.id ||
        toPoint.projectId !== project.id
      ) {
        throw new ValidationError(
          "Both security points must belong to the target project",
        );
      }
      const saved = await repository.upsertConnection({
        id: newId(),
        projectId: project.id,
        fromPointId: fromPoint.id,
        toPointId: toPoint.id,
        relation: input.relation,
        note: input.note,
        now,
      });
      publishEvent(deps, {
        entity: "connection",
        action: "upserted",
        projectSlug: project.slug,
        id: saved.id,
      });
      return buildConnectionSummary({
        connection: saved,
        fromPoint,
        toPoint,
      });
    },

    disconnectPoints: async (input) => {
      const now = clock();
      const connection = await repository.findConnectionById(input.id);
      if (connection === null)
        throw new NotFoundError(`Point connection ${input.id} not found`);
      const project = await requireProjectById(
        repository,
        connection.projectId,
      );
      await recordActor(deps, input.actor, now);
      await repository.deleteConnection(connection.id);
      publishEvent(deps, {
        entity: "connection",
        action: "deleted",
        projectSlug: project.slug,
        id: connection.id,
      });
      return { deleted: true, id: connection.id };
    },
  };
}
