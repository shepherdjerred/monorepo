package com.shepherdjerred.thestorm.snd.app.store;

import com.shepherdjerred.thestorm.core.players.RecordedNames;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/**
 * Cross-module read-only analytics view over Red Warfare's persisted matches, per-kit totals, and
 * kit ownership. All methods run off the main thread.
 */
public interface SndAnalyticsRead extends RecordedNames {

  /**
   * Extra per-player combat and objective totals aggregated from match rows plus owned kit count.
   */
  record PlayerRwfExtras(
      int arms,
      int defuses,
      int explosions,
      long damageDealt,
      int shotsFired,
      int shotsHit,
      int kitsOwned) {}

  /** One kit's lifetime totals for a single player. */
  record KitStatsRow(
      String kit,
      int matches,
      int wins,
      int losses,
      int kills,
      int assists,
      int deaths,
      int bestStreak,
      long timeMs) {}

  /** Aggregate match and objective summary for a single map. */
  record MapSummaryRow(
      String mapId,
      int matches,
      int redWins,
      int blueWins,
      int draws,
      long avgDurationMs,
      int totalKills,
      int totalArms,
      int totalDefuses) {}

  /** One human player's summary line within a finished match. */
  record MatchPlayerSummary(
      UUID playerUuid,
      String playerName,
      String team,
      String kit,
      String outcome,
      int kills,
      int deaths,
      int assists,
      int damageDealt,
      int damageTaken,
      int arms,
      int defuses,
      int explosions,
      int streaksEarned,
      int abilityUses,
      int shotsFired,
      int shotsHit,
      int steaks,
      long timeAliveMs,
      long creditsPaid) {}

  /** One finished match and its participating human player summaries. */
  record MatchSummary(
      UUID matchId,
      String mapId,
      Instant startedAt,
      Instant endedAt,
      long durationMs,
      @Nullable String winnerTeam,
      @Nullable String endReason,
      int humansCount,
      int botsCount,
      List<MatchPlayerSummary> players) {

    public MatchSummary {
      players = List.copyOf(players);
    }
  }

  /** A row of the match log. {@code sequence} orders the rows of one match. */
  record LogEntry(UUID matchId, int sequence) {}

  /** {@code killer} is null when nobody was credited. Bots have version 2 UUIDs. */
  record Fighters(@Nullable UUID killer, UUID victim) {}

  /** {@code killerKit} is null when nobody was credited. {@code cause} is an attack's name. */
  record KillMethod(@Nullable String killerKit, String cause) {}

  /** One death in a finished match. Where it happened is deliberately not readable here. */
  record Kill(LogEntry entry, Instant at, Fighters fighters, KillMethod method) {}

  /** Aggregates objective, damage, accuracy, and kit-ownership extras for {@code player}. */
  CompletableFuture<PlayerRwfExtras> playerExtras(UUID player);

  /** Per-kit lifetime totals for {@code player}, ordered by {@code matches DESC, wins DESC}. */
  CompletableFuture<List<KitStatsRow>> kitStats(UUID player);

  /** Aggregate summary rows for every map with at least one finished match. */
  CompletableFuture<List<MapSummaryRow>> mapSummaries();

  /** Latest {@code limit} finished matches, newest first, with their player summaries. */
  CompletableFuture<List<MatchSummary>> recentMatches(int limit);

  /** One finished match and its player summaries, if present. */
  CompletableFuture<Optional<MatchSummary>> matchDetail(UUID matchId);

  /**
   * Up to {@code limit} deaths at or after {@code since}, ordered by match and sequence, starting
   * after {@code after} when given.
   */
  CompletableFuture<List<Kill>> kills(Instant since, Optional<LogEntry> after, int limit);

  /** Distinct player UUIDs present in {@code snd_player_stats}. */
  CompletableFuture<Set<UUID>> knownPlayers();
}
