package com.shepherdjerred.thestorm.shops.app;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Whether each chest shop owner gets trade messages, in memory for every trade and saved behind it,
 * so {@code /shop toggle} and {@code /settings} survive restarts. Thread-safe.
 */
public final class TradeNotices {

  private final TradeNoticeStore store;
  private final Set<UUID> quiet = ConcurrentHashMap.newKeySet();
  private final Set<UUID> writing = ConcurrentHashMap.newKeySet();
  private volatile boolean loaded;

  public TradeNotices(TradeNoticeStore store) {
    this.store = store;
  }

  /** Loads every saved choice. */
  public CompletableFuture<Void> load() {
    return store
        .quiet()
        .thenAccept(saved -> {
          quiet.addAll(saved);
          loaded = true;
        });
  }

  public boolean loaded() {
    return loaded;
  }

  /** Whether {@code owner} gets trade messages. */
  public boolean notices(UUID owner) {
    return !quiet.contains(owner);
  }

  /** Sets whether {@code owner} gets trade messages; completes with the new setting once saved. */
  public CompletableFuture<Boolean> set(UUID owner, boolean notices) {
    if (!loaded) {
      return CompletableFuture.failedFuture(
          new IllegalStateException("Trade message settings are still loading"));
    }
    if (!writing.add(owner)) {
      return CompletableFuture.failedFuture(
          new IllegalStateException("A shop trade message setting is already saving"));
    }
    return store
        .save(owner, notices)
        .thenApply(saved -> {
          if (notices) {
            quiet.remove(owner);
          } else {
            quiet.add(owner);
          }
          return notices;
        })
        .whenComplete((saved, failure) -> writing.remove(owner));
  }

  /** Flips {@code owner}'s setting; completes with the new one once saved. */
  public CompletableFuture<Boolean> toggle(UUID owner) {
    return set(owner, !notices(owner));
  }

  /** Forgets {@code owner}'s choice after their stored row was erased by a reset. */
  public void forget(UUID owner) {
    quiet.remove(owner);
  }
}
