package com.shepherdjerred.thestorm.spells.app;

import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Read-only spell statistics backed by storage for cross-module readers. */
public interface SpellStatsRead {

  /** Number of distinct spell foci currently bound to {@code player}. */
  CompletableFuture<Integer> focusCount(UUID player);
}
