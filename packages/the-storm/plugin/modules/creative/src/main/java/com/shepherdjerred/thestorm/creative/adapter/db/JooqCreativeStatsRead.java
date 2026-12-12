package com.shepherdjerred.thestorm.creative.adapter.db;

import static com.shepherdjerred.thestorm.creative.adapter.db.generated.Tables.CREATIVE_CLAIMS;
import static com.shepherdjerred.thestorm.creative.adapter.db.generated.Tables.CREATIVE_RATINGS;
import static com.shepherdjerred.thestorm.creative.adapter.db.generated.Tables.CREATIVE_TRUST;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.sum;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.creative.app.CreativeStatsRead;
import com.shepherdjerred.thestorm.creative.domain.PlotGrid;
import com.shepherdjerred.thestorm.creative.domain.PlotId;
import com.shepherdjerred.thestorm.creative.domain.PlotRole;
import com.shepherdjerred.thestorm.creative.domain.PlotSurface;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jspecify.annotations.Nullable;

/** SQLite analytics queries over creative claims, ratings and trust lists. */
public final class JooqCreativeStatsRead implements CreativeStatsRead {

  private static final Comparator<PlotSummary> ORDER =
      Comparator.comparingDouble(PlotSummary::avgRating)
          .reversed()
          .thenComparing(Comparator.comparingInt(PlotSummary::ratingCount).reversed())
          .thenComparingInt(PlotSummary::plotX)
          .thenComparingInt(PlotSummary::plotZ);

  private final StormDatabase database;
  private final PlotGrid grid;

  public JooqCreativeStatsRead(StormDatabase database, PlotGrid grid) {
    this.database = database;
    this.grid = grid;
  }

  public JooqCreativeStatsRead(StormDatabase database) {
    this(database, PlotGrid.recovered());
  }

  @Override
  public CompletableFuture<List<PlotSummary>> allPlots(int limit) {
    if (limit < 0) {
      throw new IllegalArgumentException("limit must not be negative");
    }
    if (limit == 0) {
      return CompletableFuture.completedFuture(List.of());
    }
    return database.read(dsl -> readPlots(dsl, null, limit));
  }

  @Override
  public CompletableFuture<List<PlotSummary>> playerPlots(UUID owner) {
    return database.read(dsl -> readPlots(dsl, owner, null));
  }

  @Override
  public CompletableFuture<Boolean> hasPlayerClaim(UUID owner) {
    return database.read(dsl ->
        dsl.fetchExists(
            dsl.selectOne()
                .from(CREATIVE_CLAIMS)
                .where(CREATIVE_CLAIMS.OWNER.eq(owner.toString()))
                .and(CREATIVE_CLAIMS.RELEASED.eq(false))
                .and(CREATIVE_CLAIMS.STAFF_HELD.eq(false))
                .and(CREATIVE_CLAIMS.COUNTS_TOWARD_CAP.eq(true))));
  }

  private List<PlotSummary> readPlots(
      DSLContext dsl, @Nullable UUID ownerFilter, @Nullable Integer limit) {
    Condition condition =
        CREATIVE_CLAIMS
            .OWNER
            .isNotNull()
            .and(CREATIVE_CLAIMS.RELEASED.eq(false))
            .and(CREATIVE_CLAIMS.STAFF_HELD.eq(false));
    if (ownerFilter != null) {
      condition = condition.and(CREATIVE_CLAIMS.OWNER.eq(ownerFilter.toString()));
    }
    var rows =
        dsl.select(
                CREATIVE_CLAIMS.PLOT_X,
                CREATIVE_CLAIMS.PLOT_Z,
                CREATIVE_CLAIMS.OWNER,
                CREATIVE_CLAIMS.NAME,
                CREATIVE_CLAIMS.DESCRIPTION,
                CREATIVE_CLAIMS.BIOME)
            .from(CREATIVE_CLAIMS)
            .where(condition)
            .fetch();
    if (rows.isEmpty()) {
      return List.of();
    }
    var ratings = readRatings(dsl);
    var trusted = readTrustedCounts(dsl);
    var summaries = new ArrayList<PlotSummary>(rows.size());
    for (var row : rows) {
      int plotX = row.value1();
      int plotZ = row.value2();
      var id = new PlotId(plotX, plotZ);
      var home = grid.home(id);
      var rating = ratings.get(id);
      int ratingCount = rating == null ? 0 : rating.count();
      double avgRating = rating == null ? 0.0 : rating.average();
      summaries.add(
          new PlotSummary(
              plotX,
              plotZ,
              UUID.fromString(requireColumn(row.value3())),
              blankToNull(row.value4()),
              blankToNull(row.value5()),
              effectiveBiome(row.value6()),
              (int) Math.floor(home.x()),
              (int) Math.floor(home.z()),
              avgRating,
              ratingCount,
              trusted.getOrDefault(id, 0)));
    }
    summaries.sort(ORDER);
    if (limit != null && summaries.size() > limit) {
      return List.copyOf(summaries.subList(0, limit));
    }
    return List.copyOf(summaries);
  }

  private static Map<PlotId, RatingAggregate> readRatings(DSLContext dsl) {
    var rows =
        dsl.select(
                CREATIVE_RATINGS.PLOT_X,
                CREATIVE_RATINGS.PLOT_Z,
                count(),
                sum(CREATIVE_RATINGS.SCORE))
            .from(CREATIVE_RATINGS)
            .groupBy(CREATIVE_RATINGS.PLOT_X, CREATIVE_RATINGS.PLOT_Z)
            .fetch();
    var map = new HashMap<PlotId, RatingAggregate>(rows.size());
    for (var row : rows) {
      map.put(
          new PlotId(row.value1(), row.value2()),
          new RatingAggregate(row.value3(), toLong(row.value4())));
    }
    return map;
  }

  private static Map<PlotId, Integer> readTrustedCounts(DSLContext dsl) {
    var rows =
        dsl.select(CREATIVE_TRUST.PLOT_X, CREATIVE_TRUST.PLOT_Z, count())
            .from(CREATIVE_TRUST)
            .where(CREATIVE_TRUST.ROLE.ne(PlotRole.DENIED.stored()))
            .groupBy(CREATIVE_TRUST.PLOT_X, CREATIVE_TRUST.PLOT_Z)
            .fetch();
    var map = new HashMap<PlotId, Integer>(rows.size());
    for (var row : rows) {
      map.put(new PlotId(row.value1(), row.value2()), row.value3());
    }
    return map;
  }

  private static long toLong(@Nullable BigDecimal value) {
    return value == null ? 0L : value.longValueExact();
  }

  /** The stored biome, or the generator biome a claim without one keeps. */
  private static String effectiveBiome(@Nullable String stored) {
    return stored == null || stored.isBlank()
        ? PlotSurface.GENERATED_BIOME
        : PlotSurface.requireBiome(stored);
  }

  private static @Nullable String blankToNull(@Nullable String value) {
    return value == null || value.isBlank() ? null : value;
  }

  private static <T> T requireColumn(@Nullable T value) {
    if (value == null) {
      throw new IllegalStateException("a column the schema requires is NULL");
    }
    return value;
  }

  private record RatingAggregate(int count, long scoreSum) {
    private double average() {
      return count == 0 ? 0.0 : (double) scoreSum / count;
    }
  }
}
