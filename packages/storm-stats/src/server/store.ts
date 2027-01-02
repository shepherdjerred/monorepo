import { Database } from "bun:sqlite";
import {
  listConnectionReports,
  loadConnectionReport,
} from "./connection/reports.ts";
import type { StoredIngestBatch } from "@shepherdjerred/storm-stats/server/ingest/ack.ts";
import type { MinigamesQuery } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import type {
  PlayersDirectoryResponse,
  ServerOverviewResponse,
  ViewerRole,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { OnlineActivityResponse } from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import type { IngestBatch } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import type {
  EconomyOverviewResponse,
  MinigamesOverviewResponse,
  ProgressionOverviewResponse,
  RwfMatchDetailResponse,
  ServerHealthResponse,
  ServerHealthWindow,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type { SeasonalOverviewResponse } from "@shepherdjerred/storm-stats/shared/seasonal-contracts.ts";
import type {
  GameplayOverviewResponse,
  PvpOverviewResponse,
} from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import type { PlayerProfileResponse } from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import type {
  StaffBouncesResponse,
  StaffNetworkResponse,
  StaffPlayerOverlayResponse,
  StaffQueryResponse,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import type {
  ProtectionDenialsResponse,
  StaffUnexpectedWorldChangesResponse,
  TravelWindow,
  WorldChangesResponse,
} from "@shepherdjerred/storm-stats/shared/travel-contract.ts";
import {
  ANALYTICS_EXCLUDED_UUIDS_SQL_LIST,
  isAnalyticsExcludedUuid,
} from "./hygiene.ts";
import { ingestBatchInTransaction } from "./ingest/batch.ts";
import { loadServerState } from "./player-activity.ts";
import { queryOnlineActivity } from "./queries/activity.ts";
import type {
  ExploreQuery,
  ExploreResponse,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import type {
  PlayerHistoryFilters,
  PlayerHistoryResponse,
  OwnerSocialResponse,
} from "@shepherdjerred/storm-stats/shared/player-history.ts";
import { overviewActivity } from "./explore/activity-summary.ts";
import { queryExplore } from "./explore/explore.ts";
import { queryOwnerSocial } from "./queries/player-history-social.ts";
import { queryOwnerConnection } from "./queries/owner-connection.ts";
import { queryPlayerHistory } from "./queries/player-history.ts";
import {
  queryGameplayOverview,
  queryPvpOverview,
} from "./queries/combat-gameplay.ts";
import { queryEconomyOverview } from "./queries/economy.ts";
import { queryMinigamesOverview } from "./queries/minigames.ts";
import { queryServerOverview } from "./queries/overview.ts";
import { queryProgressionOverview } from "./queries/progression.ts";
import { queryRwfMatchDetail } from "./queries/rwf-match.ts";
import { duelReads } from "./queries/games/duels.ts";
import { querySeasonalOverview } from "./queries/seasonal.ts";
import {
  queryServerHealth,
  queryServerHealthSample,
} from "./queries/server-health.ts";
import {
  queryPlayerProfile,
  queryPlayersDirectory,
  type PlayersQueryOptions,
} from "./queries/players.ts";
import type { StaffQueryFilters } from "./queries/staff-filters.ts";
import {
  queryStaffBounces,
  queryStaffNetwork,
  queryStaffPlayerOverlay,
  queryStaffPlayerRaw,
  queryStaffSegment,
} from "./queries/staff.ts";
import { initializeSchema } from "./schema.ts";
import {
  isExpiredEvidence,
  queryEvidenceChunk,
  queryModeration,
} from "./queries/moderation.ts";
import { MapPictureRecords } from "./map-pictures/records.ts";
import { deleteEvidenceChunks } from "./ingest/staff.ts";
import {
  runStaffRetentionPage,
  staffRetentionCutoffDay,
} from "./staff-records/records.ts";
import {
  queryProtectionDenials,
  queryStaffUnexpectedWorldChanges,
  queryWorldChanges,
} from "./queries/travel.ts";

export function configureSqlitePragmas(db: Database): void {
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA busy_timeout = 10000");
  db.run("PRAGMA synchronous = NORMAL");
  db.run("PRAGMA foreign_keys = ON");
}

function resolveNowIso(now?: Date | string): string {
  if (now === undefined) {
    return new Date().toISOString();
  }
  return now instanceof Date ? now.toISOString() : new Date(now).toISOString();
}

export class StormStatsStore {
  readonly #db: Database;
  readonly mapPictures: MapPictureRecords;
  readonly duels: ReturnType<typeof duelReads>;
  #closed = false;

  private constructor(db: Database) {
    this.#db = db;
    initializeSchema(this.#db);
    this.mapPictures = new MapPictureRecords(this.#db);
    this.duels = duelReads(this.#db);
  }

  static open(databasePath = ":memory:"): StormStatsStore {
    const db = new Database(databasePath, { create: true });
    configureSqlitePragmas(db);
    return new StormStatsStore(db);
  }

  ping(): boolean {
    if (this.#closed) {
      return false;
    }
    try {
      const row = this.#db.query<{ ok: number }, []>("SELECT 1 AS ok").get();
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#db.close(false);
  }

  /** Runs one read. The redesigned pages' queries take the database from here. */
  read<T>(query: (db: Database) => T): T {
    return query(this.#db);
  }

  playerCount(): number {
    return (
      this.#db
        .query<{ c: number }, []>(
          `SELECT COUNT(*) AS c FROM players
           WHERE uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`,
        )
        .get()?.c ?? 0
    );
  }

  onlineCount(now?: Date | string): number {
    return loadServerState(this.#db, resolveNowIso(now)).onlinePlayers.filter(
      (p) => !isAnalyticsExcludedUuid(p.uuid),
    ).length;
  }

  serverName(): string {
    return loadServerState(this.#db).row.server_name;
  }

  listConnectionReports(now: Date) {
    return listConnectionReports(this.#db, now);
  }

  loadConnectionReport(code: string, now: Date) {
    return loadConnectionReport(this.#db, code, now);
  }

  getSkinTexture(hash: string): Uint8Array | null {
    return (
      this.#db
        .query<{ png: Uint8Array }, [string]>(
          "SELECT png FROM skin_textures WHERE hash = ?",
        )
        .get(hash)?.png ?? null
    );
  }

  putSkinTexture(hash: string, png: Uint8Array, fetchedAtIso: string): void {
    this.#db
      .query(
        "INSERT OR REPLACE INTO skin_textures (hash, png, fetched_at) VALUES (?, ?, ?)",
      )
      .run(hash, png, fetchedAtIso);
  }

  isSkinHashReferenced(hash: string): boolean {
    return (
      this.#db
        .query<{ found: number }, [string]>(
          "SELECT 1 AS found FROM players WHERE skin_texture_hash = ? LIMIT 1",
        )
        .get(hash) !== null
    );
  }

  ingestBatch(batch: IngestBatch): StoredIngestBatch {
    return ingestBatchInTransaction(this.#db, batch);
  }

  getOverview(now?: Date | string): ServerOverviewResponse {
    return queryServerOverview(this.#db, resolveNowIso(now));
  }

  getOverviewActivity(query: ExploreQuery, now: Date) {
    return overviewActivity(this.#db, query, now.toISOString());
  }

  getExplore(query: ExploreQuery, now: Date): ExploreResponse {
    return queryExplore(this.#db, query, now.toISOString());
  }

  getPlayerHistory(
    id: string,
    filters: PlayerHistoryFilters,
    now: Date,
  ): PlayerHistoryResponse | null {
    return queryPlayerHistory(this.#db, id, filters, now.toISOString());
  }

  getOwnerSocial(uuid: string, now: Date): OwnerSocialResponse | null {
    return queryOwnerSocial(this.#db, uuid, now.toISOString());
  }

  getOwnerConnection(uuid: string, now: Date) {
    return queryOwnerConnection(this.#db, uuid, now);
  }

  getActivity(now?: Date | string): OnlineActivityResponse {
    return queryOnlineActivity(this.#db, resolveNowIso(now));
  }

  getPlayers(
    options: PlayersQueryOptions,
    viewer: ViewerRole,
    now?: Date | string,
  ): PlayersDirectoryResponse {
    return queryPlayersDirectory(this.#db, options, viewer, resolveNowIso(now));
  }

  getPlayerProfile(
    idOrName: string,
    now?: Date | string,
  ): PlayerProfileResponse | null {
    return queryPlayerProfile(this.#db, idOrName, resolveNowIso(now));
  }

  getPvpOverview(now?: Date | string): PvpOverviewResponse {
    return queryPvpOverview(this.#db, resolveNowIso(now));
  }

  getGameplayOverview(now?: Date | string): GameplayOverviewResponse {
    return queryGameplayOverview(this.#db, resolveNowIso(now));
  }

  getProgressionOverview(now?: Date | string): ProgressionOverviewResponse {
    return queryProgressionOverview(this.#db, resolveNowIso(now));
  }

  getSeasonalOverview(now?: Date | string): SeasonalOverviewResponse {
    return querySeasonalOverview(this.#db, resolveNowIso(now));
  }

  getEconomyOverview(now?: Date | string): EconomyOverviewResponse {
    return queryEconomyOverview(this.#db, resolveNowIso(now));
  }

  getMinigamesOverview(
    now?: Date | string,
    query?: MinigamesQuery,
  ): MinigamesOverviewResponse {
    return queryMinigamesOverview(this.#db, resolveNowIso(now), query);
  }

  getRwfMatchDetail(
    matchId: string,
    now?: Date | string,
  ): RwfMatchDetailResponse | null {
    return queryRwfMatchDetail(this.#db, matchId, resolveNowIso(now));
  }

  getServerHealth(
    window: ServerHealthWindow = "24h",
    now?: Date | string,
    viewer?: ViewerRole,
  ): ServerHealthResponse {
    return queryServerHealth(this.#db, window, resolveNowIso(now), viewer);
  }

  getServerHealthSample(at: string, viewer?: ViewerRole) {
    return queryServerHealthSample(this.#db, at, viewer);
  }

  getWorldChanges(
    window: TravelWindow,
    now?: Date | string,
  ): WorldChangesResponse {
    return queryWorldChanges(this.#db, window, resolveNowIso(now));
  }

  getStaffUnexpectedWorldChanges(
    window: TravelWindow,
    now?: Date | string,
  ): StaffUnexpectedWorldChangesResponse {
    return queryStaffUnexpectedWorldChanges(
      this.#db,
      window,
      resolveNowIso(now),
    );
  }

  getProtectionDenials(
    window: TravelWindow,
    now?: Date | string,
  ): ProtectionDenialsResponse {
    return queryProtectionDenials(this.#db, window, resolveNowIso(now));
  }

  getStaffNetwork(now?: Date | string): StaffNetworkResponse {
    return queryStaffNetwork(this.#db, resolveNowIso(now));
  }

  getModeration(idOrName?: string) {
    return queryModeration(this.#db, idOrName);
  }

  getEvidenceChunk(evidenceId: string, chunkIndex: number) {
    return queryEvidenceChunk(this.#db, evidenceId, chunkIndex);
  }

  isExpiredEvidence(evidenceId: string, now: Date): boolean {
    return isExpiredEvidence(
      this.#db,
      evidenceId,
      staffRetentionCutoffDay(now),
    );
  }

  runStaffRetentionPage(
    request: Omit<Parameters<typeof runStaffRetentionPage>[1], "onDelete">,
  ) {
    return runStaffRetentionPage(this.#db, {
      ...request,
      onDelete: (eventId) => {
        deleteEvidenceChunks(this.#db, eventId);
      },
    });
  }

  getStaffBounces(now?: Date | string): StaffBouncesResponse {
    return queryStaffBounces(this.#db, resolveNowIso(now));
  }

  getStaffQuery(
    filters: StaffQueryFilters,
    now?: Date | string,
  ): StaffQueryResponse {
    return queryStaffSegment(this.#db, filters, resolveNowIso(now));
  }

  getStaffPlayerOverlay(
    idOrName: string,
    now?: Date | string,
  ): StaffPlayerOverlayResponse | null {
    return queryStaffPlayerOverlay(this.#db, idOrName, resolveNowIso(now));
  }

  getStaffPlayerRaw(
    idOrName: string,
    now?: Date | string,
  ): Record<string, unknown> | null {
    return queryStaffPlayerRaw(this.#db, idOrName, resolveNowIso(now));
  }
}
