package com.shepherdjerred.thestorm.essentials.app.store;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.essentials.domain.home.Home;
import com.shepherdjerred.thestorm.essentials.domain.home.HomeError;
import com.shepherdjerred.thestorm.essentials.domain.home.HomeRules;
import com.shepherdjerred.thestorm.essentials.domain.place.PlaceName;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Players' homes. */
public interface HomeStore {

  /** {@code player}'s homes, by name. */
  CompletableFuture<List<Home>> homes(UUID player);

  /** Sets {@code home}, checking the limit against the stored homes in the same transaction. */
  CompletableFuture<Result<HomeRules.Change, HomeError>> set(UUID player, Home home, int limit);

  /** Players who already have the reserved bed home. */
  CompletableFuture<Set<UUID>> bedOwners();

  /**
   * Inserts the reserved bed home when {@code player} does not have one. A bed saved in the
   * meantime is left alone. True when the row was inserted.
   */
  CompletableFuture<Boolean> insertBedIfAbsent(UUID player, Position position);

  /** Removes only the exact bed position, for cancelling a raced backfill. */
  CompletableFuture<Boolean> deleteBedIfMatches(UUID player, Position position);

  /**
   * Shares or unshares one of {@code player}'s homes with their friends. False when they have no
   * such home. Renaming a home keeps the flag; deleting it drops the flag with the home.
   */
  CompletableFuture<Boolean> share(UUID player, PlaceName name, boolean shared);

  /** The homes {@code player} has shared with friends, by name. */
  CompletableFuture<List<Home>> sharedHomes(UUID player);

  /** Deletes a home; false if it did not exist. */
  CompletableFuture<Boolean> delete(UUID player, PlaceName name);

  /** Atomically rename, refusing to overwrite an existing name. */
  CompletableFuture<Boolean> rename(UUID player, PlaceName from, PlaceName to);
}
