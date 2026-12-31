package com.shepherdjerred.thestorm.towns.app;

import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** The most chunks each town may hold, for other modules. */
@FunctionalInterface
public interface TownClaimLimits {

  /**
   * The limit the claim check enforces now, by town or camp: the owner's live Governor level when
   * they are online, and what staff granted, are in it. Towns in historical custody are left out.
   * Safe to call from any thread; completes on the main thread.
   */
  CompletableFuture<Map<UUID, Integer>> current();
}
