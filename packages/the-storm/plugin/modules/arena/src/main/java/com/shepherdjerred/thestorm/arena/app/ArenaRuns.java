package com.shepherdjerred.thestorm.arena.app;

import java.util.function.Consumer;

/**
 * Finished runs of every arena, classic and survival. Each is delivered once, on the main thread,
 * after the last fighter is out and the run's payouts have settled. Main thread only.
 */
public interface ArenaRuns {

  /** Delivers every later finished run to {@code listener} until the subscription is closed. */
  ArenaEvents.Subscription subscribe(Consumer<ArenaRun> listener);
}
