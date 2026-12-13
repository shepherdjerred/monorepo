package com.shepherdjerred.thestorm.sndbots.adapter.db;

import static com.shepherdjerred.thestorm.sndbots.adapter.db.generated.Tables.SNDBOTS_PERSONALITY_STATS;
import static com.shepherdjerred.thestorm.sndbots.adapter.db.generated.Tables.SNDBOTS_PLAYER_BONDS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.sndbots.app.SndBotsAnalyticsRead;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.sndbots.domain.personality.PersonalityCatalog;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;
import org.jooq.Record;

/**
 * {@link SndBotsAnalyticsRead} over {@code sndbots_personality_stats} and {@code
 * sndbots_player_bonds}.
 */
public final class JooqSndBotsAnalyticsRead implements SndBotsAnalyticsRead {

  private final StormDatabase database;
  private final Map<String, String> namesById;

  public JooqSndBotsAnalyticsRead(StormDatabase database, PersonalityCatalog catalog) {
    this(
        database,
        catalog.all().stream()
            .collect(Collectors.toUnmodifiableMap(Personality::id, Personality::name)));
  }

  public JooqSndBotsAnalyticsRead(StormDatabase database, Map<String, String> namesById) {
    this.database = database;
    this.namesById = Map.copyOf(namesById);
  }

  @Override
  public CompletableFuture<List<BotPersonalitySummary>> topPersonalities(int limit) {
    if (limit < 1) {
      throw new IllegalArgumentException("limit must be positive");
    }
    return database.read(dsl ->
        dsl.selectFrom(SNDBOTS_PERSONALITY_STATS)
            .where(SNDBOTS_PERSONALITY_STATS.MATCHES.gt(0))
            .orderBy(
                SNDBOTS_PERSONALITY_STATS.MU.desc(),
                SNDBOTS_PERSONALITY_STATS.WINS.desc(),
                SNDBOTS_PERSONALITY_STATS.PERSONALITY_ID.asc())
            .limit(limit)
            .fetch(this::toPersonalitySummary));
  }

  @Override
  public CompletableFuture<List<PlayerBotBondSummary>> topBonds(UUID player, int limit) {
    if (limit < 1) {
      throw new IllegalArgumentException("limit must be positive");
    }
    return database.read(dsl ->
        dsl.selectFrom(SNDBOTS_PLAYER_BONDS)
            .where(SNDBOTS_PLAYER_BONDS.PLAYER_UUID.eq(player.toString()))
            .orderBy(
                SNDBOTS_PLAYER_BONDS.POINTS.desc(),
                SNDBOTS_PLAYER_BONDS.MATCHES_TOGETHER.desc(),
                SNDBOTS_PLAYER_BONDS.PERSONALITY_ID.asc())
            .limit(limit)
            .fetch(this::toBondSummary));
  }

  private BotPersonalitySummary toPersonalitySummary(Record row) {
    var personalityId = row.get(SNDBOTS_PERSONALITY_STATS.PERSONALITY_ID);
    return new BotPersonalitySummary(
        personalityId,
        displayName(personalityId),
        row.get(SNDBOTS_PERSONALITY_STATS.MATCHES),
        row.get(SNDBOTS_PERSONALITY_STATS.WINS),
        row.get(SNDBOTS_PERSONALITY_STATS.KILLS),
        row.get(SNDBOTS_PERSONALITY_STATS.DEATHS),
        row.get(SNDBOTS_PERSONALITY_STATS.PLANTS),
        row.get(SNDBOTS_PERSONALITY_STATS.DEFUSES),
        row.get(SNDBOTS_PERSONALITY_STATS.MU),
        row.get(SNDBOTS_PERSONALITY_STATS.SIGMA));
  }

  private PlayerBotBondSummary toBondSummary(Record row) {
    var personalityId = row.get(SNDBOTS_PLAYER_BONDS.PERSONALITY_ID);
    return new PlayerBotBondSummary(
        personalityId,
        displayName(personalityId),
        row.get(SNDBOTS_PLAYER_BONDS.LEVEL),
        row.get(SNDBOTS_PLAYER_BONDS.POINTS),
        row.get(SNDBOTS_PLAYER_BONDS.MATCHES_TOGETHER),
        row.get(SNDBOTS_PLAYER_BONDS.WINS_TOGETHER),
        row.get(SNDBOTS_PLAYER_BONDS.MATCHES_AGAINST),
        row.get(SNDBOTS_PLAYER_BONDS.CLUTCH_SAVES),
        row.get(SNDBOTS_PLAYER_BONDS.CO_OBJECTIVES));
  }

  private String displayName(String personalityId) {
    return namesById.getOrDefault(personalityId, personalityId);
  }
}
