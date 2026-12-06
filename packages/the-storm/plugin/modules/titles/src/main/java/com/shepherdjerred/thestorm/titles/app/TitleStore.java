package com.shepherdjerred.thestorm.titles.app;

import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** Asynchronous persistence port for each player's equipped chat title. */
public interface TitleStore {

  /**
   * Returns the equipped title id for {@code playerId}. An absent row defaults to {@code
   * "newcomer"}; an explicitly cleared title returns {@link Optional#empty()}.
   */
  CompletableFuture<Optional<String>> equipped(UUID playerId);

  /** Persists {@code titleId} for {@code playerId}, or {@code null} to explicitly clear it. */
  CompletableFuture<Void> setEquipped(UUID playerId, @Nullable String titleId);

  /** Deletes the player's stored title row, returning them to first-join state. */
  CompletableFuture<Void> reset(UUID playerId);
}
