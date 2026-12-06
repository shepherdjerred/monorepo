package com.shepherdjerred.thestorm.rwfbots.adapter.db;

import static com.shepherdjerred.thestorm.rwfbots.adapter.db.generated.Tables.RWFBOTS_PERSONALITY_STATS;
import static com.shepherdjerred.thestorm.rwfbots.adapter.db.generated.Tables.RWFBOTS_PLAYER_BONDS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.rwfbots.app.RwfBotsAnalyticsRead;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.PersonalityCatalog;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;
import org.jooq.Record;

/**
 * {@link RwfBotsAnalyticsRead} over {@code rwfbots_personality_stats} and {@code
 * rwfbots_player_bonds}.
 */
public final class JooqRwfBotsAnalyticsRead implements RwfBotsAnalyticsRead {

  private final StormDatabase database;
  private final Map<String, String> namesById;

  public JooqRwfBotsAnalyticsRead(StormDatabase database, PersonalityCatalog catalog) {
    this(
        database,
        catalog.all().stream()
            .collect(Collectors.toUnmodifiableMap(Personality::id, Personality::name)));
  }

  public JooqRwfBotsAnalyticsRead(StormDatabase database, Map<String, String> namesById) {
    this.database = database;
    this.namesById = Map.copyOf(namesById);
  }

  @Override
  public CompletableFuture<List<BotPersonalitySummary>> topPersonalities(int limit) {
    if (limit < 1) {
      throw new IllegalArgumentException("limit must be positive");
    }
    return database.read(dsl ->
        dsl.selectFrom(RWFBOTS_PERSONALITY_STATS)
            .where(RWFBOTS_PERSONALITY_STATS.MATCHES.gt(0))
            .orderBy(
                RWFBOTS_PERSONALITY_STATS.MU.desc(),
                RWFBOTS_PERSONALITY_STATS.WINS.desc(),
                RWFBOTS_PERSONALITY_STATS.PERSONALITY_ID.asc())
            .limit(limit)
            .fetch(this::toPersonalitySummary));
  }

  @Override
  public CompletableFuture<List<PlayerBotBondSummary>> topBonds(UUID player, int limit) {
    if (limit < 1) {
      throw new IllegalArgumentException("limit must be positive");
    }
    return database.read(dsl ->
        dsl.selectFrom(RWFBOTS_PLAYER_BONDS)
            .where(RWFBOTS_PLAYER_BONDS.PLAYER_UUID.eq(player.toString()))
            .orderBy(
                RWFBOTS_PLAYER_BONDS.POINTS.desc(),
                RWFBOTS_PLAYER_BONDS.MATCHES_TOGETHER.desc(),
                RWFBOTS_PLAYER_BONDS.PERSONALITY_ID.asc())
            .limit(limit)
            .fetch(this::toBondSummary));
  }

  private BotPersonalitySummary toPersonalitySummary(Record row) {
    var personalityId = row.get(RWFBOTS_PERSONALITY_STATS.PERSONALITY_ID);
    return new BotPersonalitySummary(
        personalityId,
        displayName(personalityId),
        row.get(RWFBOTS_PERSONALITY_STATS.MATCHES),
        row.get(RWFBOTS_PERSONALITY_STATS.WINS),
        row.get(RWFBOTS_PERSONALITY_STATS.KILLS),
        row.get(RWFBOTS_PERSONALITY_STATS.DEATHS),
        row.get(RWFBOTS_PERSONALITY_STATS.PLANTS),
        row.get(RWFBOTS_PERSONALITY_STATS.DEFUSES),
        row.get(RWFBOTS_PERSONALITY_STATS.MU),
        row.get(RWFBOTS_PERSONALITY_STATS.SIGMA));
  }

  private PlayerBotBondSummary toBondSummary(Record row) {
    var personalityId = row.get(RWFBOTS_PLAYER_BONDS.PERSONALITY_ID);
    return new PlayerBotBondSummary(
        personalityId,
        displayName(personalityId),
        row.get(RWFBOTS_PLAYER_BONDS.LEVEL),
        row.get(RWFBOTS_PLAYER_BONDS.POINTS),
        row.get(RWFBOTS_PLAYER_BONDS.MATCHES_TOGETHER),
        row.get(RWFBOTS_PLAYER_BONDS.WINS_TOGETHER),
        row.get(RWFBOTS_PLAYER_BONDS.MATCHES_AGAINST),
        row.get(RWFBOTS_PLAYER_BONDS.CLUTCH_SAVES),
        row.get(RWFBOTS_PLAYER_BONDS.CO_OBJECTIVES));
  }

  private String displayName(String personalityId) {
    return namesById.getOrDefault(personalityId, personalityId);
  }
}
