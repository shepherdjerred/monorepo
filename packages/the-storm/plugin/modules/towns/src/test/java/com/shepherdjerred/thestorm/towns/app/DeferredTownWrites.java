package com.shepherdjerred.thestorm.towns.app;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;

/** A main-thread test queue for holding, rejecting and completing durable changes and reloads. */
abstract class DeferredTownWrites {
  abstract TownsSnapshot snapshot();

  private final List<Write> pending = new ArrayList<>();
  private boolean holdReload;
  private CompletableFuture<TownsSnapshot> heldReload = new CompletableFuture<>();

  private record Write(Runnable apply, CompletableFuture<Void> done) {}

  int pending() {
    return pending.size();
  }

  final CompletableFuture<Void> record(Runnable apply) {
    var done = new CompletableFuture<Void>();
    pending.add(new Write(apply, done));
    return done;
  }

  void succeed() {
    var write = pending.removeFirst();
    write.apply().run();
    write.done().complete(null);
  }

  /** Completes every outstanding write successfully, in order. */
  void succeedAll() {
    while (!pending.isEmpty()) {
      succeed();
    }
  }

  void fail() {
    pending.removeFirst().done().completeExceptionally(new IllegalStateException("disk full"));
  }

  void failAndHoldReload() {
    holdReload = true;
    fail();
  }

  void finishReload() {
    heldReload.complete(snapshot());
  }

  void failReload() {
    heldReload.completeExceptionally(new IllegalStateException("database gone"));
  }

  public CompletableFuture<TownsSnapshot> loadAll() {
    if (holdReload) {
      heldReload = new CompletableFuture<>();
      return heldReload;
    }
    return CompletableFuture.completedFuture(snapshot());
  }
}
