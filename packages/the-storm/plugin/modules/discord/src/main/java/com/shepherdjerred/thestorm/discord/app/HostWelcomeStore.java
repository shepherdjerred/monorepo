package com.shepherdjerred.thestorm.discord.app;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Persistent tracking of first-session welcomes and active forwarding windows. */
public interface HostWelcomeStore {

  /** Finds a player's stored welcome/watch record, if any. */
  CompletableFuture<Optional<HostWelcomeRecord>> find(UUID player);

  /** Inserts or updates a player's welcome/watch record. */
  CompletableFuture<Void> save(HostWelcomeRecord record);

  /** Extends {@code watchUntil} if {@code newWatchUntil} is later than the current value. */
  CompletableFuture<Void> extendWatch(UUID player, Instant newWatchUntil);

  /** Returns the most recently sent welcome lines (newest first), up to {@code limit}. */
  CompletableFuture<List<String>> recentWelcomes(int limit);

  /** Returns all records whose watch window is still active at {@code now}. */
  CompletableFuture<List<HostWelcomeRecord>> activeWatches(Instant now);

  /** Erases a player's stored record when their account is reset. */
  CompletableFuture<Void> reset(UUID player);
}
