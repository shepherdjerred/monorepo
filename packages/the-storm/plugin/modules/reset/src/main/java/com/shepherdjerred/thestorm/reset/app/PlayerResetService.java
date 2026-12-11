package com.shepherdjerred.thestorm.reset.app;

import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Runs complete resets one at a time per player and resumes interrupted work. */
public final class PlayerResetService {

  /** Main-thread scheduling, the reset marker clock and stage diagnostics. */
  public record Timing(
      Scheduler scheduler, InstantSource time, java.util.function.Consumer<String> log) {}

  private final ResetStore store;
  private final PlayerResetRegistry modules;
  private final ResetOperations operations;
  private final Timing timing;
  private final Map<UUID, CompletableFuture<Void>> running = new HashMap<>();
  private final PendingResets markers = new PendingResets();

  public PlayerResetService(
      ResetStore store, PlayerResetRegistry modules, ResetOperations operations, Timing timing) {
    this.store = store;
    this.modules = modules;
    this.operations = operations;
    this.timing = timing;
  }

  /** The markers the login gate reads. */
  public PendingResets pendingResets() {
    return markers;
  }

  /**
   * Starts a reset, or returns the reset already running for this player. Call on the main thread
   * after the stored markers load.
   */
  public CompletableFuture<Void> reset(UUID player) {
    if (markers.admit(player) == PendingResets.Admission.UNAVAILABLE) {
      throw new IllegalStateException("Reset markers have not loaded");
    }
    var existing = running.get(player);
    if (existing != null) {
      return existing;
    }
    var result =
        store
            .begin(player, timing.time().instant())
            .thenRun(() -> markers.begin(player))
            .thenRunAsync(() -> operations.kick(player), timing.scheduler().mainThread())
            .thenComposeAsync(ignored -> modules.reset(player), timing.scheduler().mainThread())
            .thenRunAsync(
                () -> timing.log().accept("Module state reset for " + player),
                timing.scheduler().mainThread())
            .thenComposeAsync(
                ignored -> operations.eraseVanilla(player), timing.scheduler().mainThread())
            .thenRunAsync(
                () -> timing.log().accept("Vanilla reset complete for " + player),
                timing.scheduler().mainThread())
            .thenCompose(ignored -> operations.clearPermissions(player))
            .thenRunAsync(
                () -> timing.log().accept("Permissions reset complete for " + player),
                timing.scheduler().mainThread())
            .thenCompose(ignored -> store.finish(player))
            .thenRun(() -> markers.finish(player));
    running.put(player, result);
    var _ =
        result.whenCompleteAsync(
            (ignored, failure) -> running.remove(player), timing.scheduler().mainThread());
    return result;
  }

  /**
   * Loads the durable markers into {@link #pendingResets}, which opens login, and resumes every
   * incomplete reset. Call on the main thread after modules are ready.
   */
  public CompletableFuture<Void> resume() {
    return store
        .pending()
        .thenComposeAsync(
            pending -> {
              markers.load(pending);
              var ready = CompletableFuture.<Void>completedFuture(null);
              var attempts = new ArrayList<CompletableFuture<Void>>();
              for (var player : pending) {
                var attempt =
                    ready.thenComposeAsync(
                        ignored -> reset(player), timing.scheduler().mainThread());
                attempts.add(attempt);
                ready = attempt.handle((ignored, failure) -> null);
              }
              return CompletableFuture.allOf(attempts.toArray(CompletableFuture<?>[]::new));
            },
            timing.scheduler().mainThread());
  }
}
