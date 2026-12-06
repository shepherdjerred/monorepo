package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.rwf.app.store.RwfAnalyticsRead;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** Maps stored RWF match summaries to wire events with deterministic deduplication IDs. */
public final class RwfMatchMapper {

  private RwfMatchMapper() {}

  /**
   * Deterministic event UUID for an RWF match so live emission and startup backfill deduplicate.
   */
  public static UUID deterministicEventId(UUID matchId) {
    return UUID.nameUUIDFromBytes(("rwf-match:" + matchId).getBytes(StandardCharsets.UTF_8));
  }

  public static StatsWire.RwfMatchCompletedEvent toWireEvent(
      RwfAnalyticsRead.MatchSummary summary) {
    var eventId = deterministicEventId(summary.matchId());
    var players =
        summary.players().stream()
            .map(p ->
                new StatsWire.RwfMatchPlayer(
                    p.playerUuid().toString(),
                    CombatClassifier.boundName(p.playerName()),
                    p.team(),
                    p.kit(),
                    p.outcome(),
                    Math.max(0, p.kills()),
                    Math.max(0, p.deaths()),
                    Math.max(0, p.assists()),
                    Math.max(0, p.damageDealt()),
                    Math.max(0, p.damageTaken()),
                    Math.max(0, p.arms()),
                    Math.max(0, p.defuses()),
                    Math.max(0, p.explosions()),
                    Math.max(0, p.streaksEarned()),
                    Math.max(0, p.abilityUses()),
                    Math.max(0, p.shotsFired()),
                    Math.max(0, p.shotsHit()),
                    Math.max(0, p.steaks()),
                    Math.max(0L, p.timeAliveMs()),
                    Math.max(0L, p.creditsPaid())))
            .toList();
    return new StatsWire.RwfMatchCompletedEvent(
        "rwf_match_completed",
        eventId.toString(),
        summary.endedAt().toString(),
        summary.matchId().toString(),
        summary.mapId(),
        summary.startedAt().toString(),
        summary.endedAt().toString(),
        Math.max(0L, summary.durationMs()),
        summary.winnerTeam(),
        summary.endReason(),
        Math.max(0, summary.humansCount()),
        Math.max(0, summary.botsCount()),
        players);
  }
}
