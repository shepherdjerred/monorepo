package com.shepherdjerred.thestorm.messages.app;

import java.util.concurrent.CompletableFuture;

/**
 * The server-wide {@code the-storm-game-announcements-enabled} rollout, read per announcement
 * without blocking.
 */
@FunctionalInterface
public interface GameAnnouncementRollout {

  CompletableFuture<Boolean> enabled();

  /** A rollout that always answers {@code on}. */
  static GameAnnouncementRollout fixed(boolean on) {
    return () -> CompletableFuture.completedFuture(on);
  }
}
