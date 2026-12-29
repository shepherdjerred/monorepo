package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.lock.LockModes;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.BiConsumer;

/** Sticky lock modes, held in memory and saved behind it. Main thread only. */
public final class ModeBook {

  private final Map<UUID, LockModes> modes = new HashMap<>();
  private final Map<UUID, LockModes> stored = new HashMap<>();
  private final Map<UUID, CompletableFuture<Void>> latest = new HashMap<>();

  record Saving(Executor main, BiConsumer<CompletableFuture<Void>, Throwable> reload) {}

  Change<LockModes> store(
      UUID player, LockModes next, CompletableFuture<Void> write, Saving saving) {
    put(player, next);
    var saved = new CompletableFuture<Void>();
    latest.put(player, saved);
    var _ =
        write.whenCompleteAsync(
            (ok, failure) -> {
              var newest = latest.remove(player, saved);
              if (failure == null) {
                committed(player, next);
                saved.complete(null);
              } else {
                if (newest) put(player, stored(player));
                saving.reload().accept(saved, failure);
              }
            },
            saving.main());
    return new Change<>(next, saved);
  }

  public LockModes get(UUID player) {
    return modes.getOrDefault(player, LockModes.NONE);
  }

  public void put(UUID player, LockModes next) {
    modes.put(player, next);
  }

  public LockModes stored(UUID player) {
    return stored.getOrDefault(player, LockModes.NONE);
  }

  public void committed(UUID player, LockModes next) {
    stored.put(player, next);
  }

  public void load(Map<UUID, LockModes> loaded) {
    modes.clear();
    modes.putAll(loaded);
    stored.clear();
    stored.putAll(loaded);
  }
}
