package com.shepherdjerred.thestorm.skygear.app;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** What the movement items remember across restarts. No call blocks. */
public interface SkygearStore {

  /**
   * What one player has had from the Skywright.
   *
   * @param gifted whether the Skywright already gave the free charm
   * @param charmReadyAt when a charm may next save this player
   */
  record Traveller(UUID player, boolean gifted, Instant charmReadyAt) {}

  CompletableFuture<List<Traveller>> travellers();

  CompletableFuture<Void> save(Traveller traveller);

  /** Forgets everything about {@code player}. */
  CompletableFuture<Void> reset(UUID player);
}
