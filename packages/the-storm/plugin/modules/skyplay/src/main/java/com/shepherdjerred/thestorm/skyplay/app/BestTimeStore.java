package com.shepherdjerred.thestorm.skyplay.app;

import com.shepherdjerred.thestorm.skyplay.domain.race.BestTime;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Stored race times: one for each player and course. */
public interface BestTimeStore {

  CompletableFuture<List<BestTime>> all();

  /** Keeps {@code time} in place of the player's earlier one on that course. */
  CompletableFuture<Void> save(BestTime time);

  /** Forgets everything races know about {@code player}. */
  CompletableFuture<Void> reset(UUID player);
}
