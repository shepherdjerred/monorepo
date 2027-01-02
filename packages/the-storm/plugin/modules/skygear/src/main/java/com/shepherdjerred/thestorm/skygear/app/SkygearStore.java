package com.shepherdjerred.thestorm.skygear.app;

import com.shepherdjerred.thestorm.skygear.domain.Deployment;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** What the movement items remember across restarts. No call blocks. */
public interface SkygearStore {

  /**
   * A bridge or vent as stored.
   *
   * @param standing whether it is in the world, rather than owed to its owner
   */
  record Kept(Deployment deployment, boolean standing) {}

  /**
   * What one player has had from the Skywright.
   *
   * @param gifted whether the Skywright already gave the free charm
   * @param charmReadyAt when a charm may next save this player
   */
  record Traveller(UUID player, boolean gifted, Instant charmReadyAt) {}

  CompletableFuture<List<Kept>> deployments();

  /** Records a bridge or vent as standing, or as owed to its owner. */
  CompletableFuture<Void> keep(Kept kept);

  CompletableFuture<Void> forget(UUID deployment);

  CompletableFuture<List<Traveller>> travellers();

  CompletableFuture<Void> save(Traveller traveller);

  /** Forgets everything about {@code player}. */
  CompletableFuture<Void> reset(UUID player);
}
