package com.shepherdjerred.thestorm.messages.app;

import java.util.concurrent.CompletableFuture;

/** The server-wide {@code the-storm-game-announcements-enabled} rollout, read per announcement. */
@FunctionalInterface
public interface GameAnnouncementRollout {

  CompletableFuture<Boolean> enabled();

  /** A rollout that always answers {@code on}. */
  static GameAnnouncementRollout fixed(boolean on) {
    return () -> CompletableFuture.completedFuture(on);
  }
}
