package com.shepherdjerred.thestorm.arena.app.store;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import java.util.concurrent.CompletableFuture;

/** How often each player has played each class in a finished run. */
public interface ClassRunStore {

  /** Adds one run to the class each of {@code run}'s fighters played. */
  CompletableFuture<Void> record(ArenaRun run);
}
