package com.shepherdjerred.thestorm.arena.app;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Public, completed match results in commit order for the Stats exporter. */
public interface DuelResults {
  record Entry(long sequence, UUID matchId, Instant endedAt, String json) {}

  CompletableFuture<List<Entry>> after(long cursor, int limit);
}
