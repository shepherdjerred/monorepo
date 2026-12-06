package com.shepherdjerred.thestorm.qol.app;

import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Read-only quality-of-life statistics backed by storage for cross-module readers. */
public interface QolStatsRead {

  /** Grave counts and owned deposit bank count for {@code player}. */
  CompletableFuture<PlayerQolSummary> playerSummary(UUID player);

  /**
   * Snapshot of a player's stored quality-of-life statistics.
   *
   * @param gravesCreated total graves created for the player
   * @param gravesRecovered graves whose stored contents were emptied and cleared
   * @param gravesExpired active graves currently marked expired
   * @param depositBanksCount deposit banks owned by the player
   */
  record PlayerQolSummary(
      int gravesCreated, int gravesRecovered, int gravesExpired, int depositBanksCount) {

    public static final PlayerQolSummary EMPTY = new PlayerQolSummary(0, 0, 0, 0);
  }
}
