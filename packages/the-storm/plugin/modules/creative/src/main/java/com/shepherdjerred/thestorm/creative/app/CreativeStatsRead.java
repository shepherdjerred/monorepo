package com.shepherdjerred.thestorm.creative.app;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** Read-only analytics over creative plot claims, ratings, and trust lists for other modules. */
public interface CreativeStatsRead {

  /** Summary of one active player-owned creative plot with world center coordinates and ratings. */
  record PlotSummary(
      int plotX,
      int plotZ,
      UUID ownerUuid,
      @Nullable String name,
      @Nullable String description,
      String biome,
      int worldX,
      int worldZ,
      double avgRating,
      int ratingCount,
      int trustedCount) {}

  /** Active player-owned plots ordered by highest average rating, then rating count. */
  CompletableFuture<List<PlotSummary>> allPlots(int limit);

  /** Active plots owned by {@code owner}, ordered by highest average rating, then rating count. */
  CompletableFuture<List<PlotSummary>> playerPlots(UUID owner);

  /** Whether the player currently owns a plot they claimed themselves. */
  CompletableFuture<Boolean> hasPlayerClaim(UUID owner);
}
