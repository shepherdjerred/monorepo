package com.shepherdjerred.thestorm.essentials.app;

import com.shepherdjerred.thestorm.essentials.app.store.TpaToggleStore;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;

/**
 * Whether each player accepts teleport requests: held by {@link TpaDesk} for {@code /tpa} and saved
 * behind it, so {@code /tptoggle} and {@code /settings} survive restarts. Main thread only.
 */
public final class TpaToggles {

  private final TpaDesk desk;
  private final TpaToggleStore store;
  private final Executor mainThread;
  private final Set<UUID> writing = new HashSet<>();
  private boolean loaded;

  public TpaToggles(TpaDesk desk, TpaToggleStore store, Executor mainThread) {
    this.desk = desk;
    this.store = store;
    this.mainThread = mainThread;
  }

  /** Loads saved choices into the desk, completing on the main thread. */
  public CompletableFuture<Void> load() {
    return store
        .declining()
        .thenAcceptAsync(
            declining -> {
              declining.forEach(player -> desk.setAccepting(player, false));
              loaded = true;
            },
            mainThread);
  }

  public boolean loaded() {
    return loaded;
  }

  public boolean accepting(UUID player) {
    return desk.isAccepting(player);
  }

  /** Sets whether {@code player} accepts requests; completes with the new setting once saved. */
  public CompletableFuture<Boolean> set(UUID player, boolean accepting) {
    if (!loaded) {
      return CompletableFuture.failedFuture(
          new IllegalStateException("Teleport request settings are still loading"));
    }
    if (!writing.add(player)) {
      return CompletableFuture.failedFuture(
          new IllegalStateException("A teleport request setting is already saving"));
    }
    return store
        .save(player, accepting)
        .whenCompleteAsync(
            (saved, failure) -> {
              if (failure == null) {
                desk.setAccepting(player, accepting);
              }
              writing.remove(player);
            },
            mainThread)
        .thenApply(saved -> accepting);
  }

  /** Flips {@code player}'s setting; completes with the new one once saved. */
  public CompletableFuture<Boolean> toggle(UUID player) {
    return set(player, !accepting(player));
  }

  /** Forgets {@code player}'s choice after their stored row was erased by a reset. */
  public void forget(UUID player) {
    desk.setAccepting(player, true);
  }
}
