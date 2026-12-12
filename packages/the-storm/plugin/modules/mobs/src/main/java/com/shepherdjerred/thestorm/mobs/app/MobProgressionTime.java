package com.shepherdjerred.thestorm.mobs.app;

import com.shepherdjerred.thestorm.essentials.app.ActivityFeed;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;

/** Tracks active milliseconds in memory, serializing asynchronous activity notifications. */
public final class MobProgressionTime {
  private static final Duration CHECKPOINT = Duration.ofMinutes(1);

  private final InstantSource time;
  private final MobProgressionTimeStore store;
  private final Consumer<Throwable> failure;
  private final Runnable unsubscribe;
  private final Map<UUID, Entry> entries = new HashMap<>();
  private final Set<UUID> resetBeforeLoad = new HashSet<>();
  private boolean ready;
  private boolean stopped;

  private static final class Entry {
    Duration accumulated = Duration.ZERO;
    Instant observedAt;
    Instant queuedAt;
    long queuedMillis;
    boolean active;

    Entry(Instant now) {
      observedAt = now;
      queuedAt = now;
    }

    Duration activeAt(Instant now) {
      if (!active) return accumulated;
      var elapsed = Duration.between(observedAt, now);
      if (elapsed.isNegative()) {
        throw new IllegalStateException("mob progression clock moved backwards");
      }
      return accumulated.plus(elapsed);
    }
  }

  public MobProgressionTime(
      InstantSource time,
      MobProgressionTimeStore store,
      ActivityFeed activityFeed,
      Consumer<Throwable> failure) {
    this.time = time;
    this.store = store;
    this.failure = failure;
    var _ = store.load().thenAccept(this::loaded).exceptionally(this::report);
    unsubscribe = activityFeed.observe(this::activity);
  }

  private synchronized void loaded(Map<UUID, Long> saved) {
    if (stopped) return;
    var now = time.instant();
    saved.forEach((id, recordedMillis) -> {
      if (resetBeforeLoad.contains(id)) return;
      var entry = entries.computeIfAbsent(id, _ -> new Entry(now));
      entry.accumulated = entry.accumulated.plusMillis(recordedMillis);
      entry.queuedMillis = recordedMillis;
    });
    resetBeforeLoad.clear();
    ready = true;
    entries.forEach((id, entry) -> {
      if (!entry.active) checkpoint(id, entry, now);
    });
  }

  private synchronized void activity(UUID id, boolean active) {
    if (stopped) return;
    var now = time.instant();
    var entry = entries.computeIfAbsent(id, _ -> new Entry(now));
    entry.accumulated = entry.activeAt(now);
    var paused = entry.active && !active;
    entry.active = active;
    entry.observedAt = now;
    if (ready && (paused || (active && !now.isBefore(entry.queuedAt.plus(CHECKPOINT))))) {
      checkpoint(id, entry, now);
    }
  }

  // The spawn ceiling reads zero while the durable record is loading.
  public synchronized long millis(UUID id) {
    var entry = entries.get(id);
    return ready && entry != null ? entry.activeAt(time.instant()).toMillis() : 0;
  }

  // The reset workflow holds the player offline while their stores are cleared.
  public synchronized CompletableFuture<Void> reset(UUID id) {
    entries.remove(id);
    if (!ready) resetBeforeLoad.add(id);
    return store.reset(id);
  }

  public synchronized void stop() {
    stopped = true;
    unsubscribe.run();
    var now = time.instant();
    if (ready) {
      entries.forEach((id, entry) -> {
        entry.accumulated = entry.activeAt(now);
        entry.active = false;
        checkpoint(id, entry, now);
      });
    }
  }

  private void checkpoint(UUID id, Entry entry, Instant now) {
    var snapshot = entry.accumulated.toMillis();
    if (snapshot == entry.queuedMillis) return;
    entry.queuedAt = now;
    entry.queuedMillis = snapshot;
    var _ =
        store
            .save(id, snapshot)
            .exceptionally(error -> {
              retryCheckpoint(entry, snapshot);
              return report(error);
            });
  }

  private synchronized void retryCheckpoint(Entry entry, long snapshot) {
    if (entry.queuedMillis == snapshot) entry.queuedMillis = -1;
  }

  private Void report(Throwable error) {
    failure.accept(error);
    return null;
  }
}
