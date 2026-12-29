package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockBatch;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Reserve the whole review or nothing. Keep the old access in the live index until SQLite commits.
 */
public final class LockBatchWriter {
  private final LockService locks;
  private final LocksStore store;
  private final Clocks clocks;

  LockBatchWriter(LockService locks, LocksStore store, Clocks clocks) {
    this.locks = locks;
    this.store = store;
    this.clocks = clocks;
  }

  public CompletableFuture<Boolean> apply(UUID actor, LockBatch batch) {
    var book = locks.book();
    if (!batch.actor().equals(actor)
        || batch.edits().isEmpty()
        || !batch.matches(book::byId)
        || batch.edits().stream().anyMatch(edit -> locks.busy(edit.before()))) {
      return CompletableFuture.completedFuture(false);
    }
    var updates =
        batch.edits().stream()
            .map(edit -> {
              var latest = book.byId(edit.before().id()).orElseThrow();
              return edit.after().touched(latest.options().lastUsed());
            })
            .toList();
    updates.forEach(locks::reserve);
    return store
        .saveAll(updates)
        .handleAsync(
            (done, failure) -> {
              finish(updates, failure == null);
              if (failure != null) throw new java.util.concurrent.CompletionException(failure);
              return true;
            },
            clocks.mainThread());
  }

  private void finish(List<Lock> updates, boolean success) {
    if (success) updates.forEach(locks.book()::put);
    updates.forEach(lock -> locks.settle(lock.id()));
    locks.flushDeferred();
    if (success) locks.changed(updates.getFirst().owner());
  }
}
