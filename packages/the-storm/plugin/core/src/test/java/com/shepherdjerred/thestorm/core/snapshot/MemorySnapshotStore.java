package com.shepherdjerred.thestorm.core.snapshot;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Rows keyed by player, with the restored mark kept beside them. */
final class MemorySnapshotStore implements SnapshotStore {

  final Map<UUID, Snapshot> rows = new HashMap<>();
  final Map<UUID, Instant> restoredAt = new HashMap<>();
  boolean failSaves;
  boolean holdMarks;
  boolean holdDeletes;

  @Override
  public CompletableFuture<Void> save(Snapshot snapshot) {
    if (failSaves) {
      return CompletableFuture.failedFuture(new IllegalStateException("disk full"));
    }
    rows.put(snapshot.player(), snapshot);
    restoredAt.remove(snapshot.player());
    return CompletableFuture.completedFuture(null);
  }

  @Override
  public CompletableFuture<Boolean> markRestored(UUID player, Instant at) {
    if (holdMarks) {
      return new CompletableFuture<>();
    }
    if (!rows.containsKey(player) || restoredAt.containsKey(player)) {
      return CompletableFuture.completedFuture(false);
    }
    restoredAt.put(player, at);
    return CompletableFuture.completedFuture(true);
  }

  @Override
  public CompletableFuture<Void> deleteRestored(UUID player) {
    if (holdDeletes) {
      return new CompletableFuture<>();
    }
    if (restoredAt.containsKey(player)) {
      rows.remove(player);
    }
    return CompletableFuture.completedFuture(null);
  }

  @Override
  public CompletableFuture<List<Snapshot>> loadAll() {
    return CompletableFuture.completedFuture(unrestored());
  }

  List<Snapshot> unrestored() {
    var unrestored = new ArrayList<Snapshot>();
    rows.forEach((player, snapshot) -> {
      if (!restoredAt.containsKey(player)) {
        unrestored.add(snapshot);
      }
    });
    return unrestored;
  }
}
