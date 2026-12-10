package com.shepherdjerred.thestorm.stats.app;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * When the game server first saw a player. Backfilled snapshots cover players who never had a
 * recorded session, so storm-stats takes their first-seen time from here, not from the capture.
 */
@FunctionalInterface
public interface FirstPlayedRead {

  /** The server's first-join time for {@code playerUuid}, empty when the server has none. */
  CompletableFuture<Optional<Instant>> firstPlayed(UUID playerUuid);

  /** A source that knows no first-join times, for runtimes without a game server. */
  static FirstPlayedRead unknown() {
    return playerUuid -> CompletableFuture.completedFuture(Optional.empty());
  }
}
