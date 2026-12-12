package com.shepherdjerred.thestorm.titles.app;

import com.shepherdjerred.thestorm.titles.domain.CustomTitleText;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** Asynchronous persistence port for each player's equipped chat title and unlock history. */
public interface TitleStore {

  /**
   * Returns the equipped title id for {@code playerId}. An absent row defaults to {@code
   * "newcomer"}; an explicitly cleared title returns {@link Optional#empty()}.
   */
  CompletableFuture<Optional<String>> equipped(UUID playerId);

  /** Persists {@code titleId} for {@code playerId}, or {@code null} to explicitly clear it. */
  CompletableFuture<Void> setEquipped(UUID playerId, @Nullable String titleId);

  /** Every recorded unlock for {@code playerId}, by title id. */
  CompletableFuture<Map<String, TitleUnlock>> unlocks(UUID playerId);

  /**
   * Records {@code titleIds} as unlocked at {@code at}. A title already recorded keeps its first
   * record.
   */
  CompletableFuture<Void> recordUnlocks(
      UUID playerId, Set<String> titleIds, Instant at, boolean backfilled);

  /** {@code playerId}'s own wording for the OG title, if they set one. */
  CompletableFuture<Optional<CustomTitleText>> customText(UUID playerId);

  /** Saves {@code text} as {@code playerId}'s OG title wording, replacing any earlier one. */
  CompletableFuture<Void> setCustomText(UUID playerId, CustomTitleText text, Instant at);

  /** Removes {@code playerId}'s OG title wording; false if they had none. */
  CompletableFuture<Boolean> clearCustomText(UUID playerId);

  /**
   * Deletes the player's equipped title, unlock history and OG title wording, returning them to
   * first-join state.
   */
  CompletableFuture<Void> reset(UUID playerId);
}
