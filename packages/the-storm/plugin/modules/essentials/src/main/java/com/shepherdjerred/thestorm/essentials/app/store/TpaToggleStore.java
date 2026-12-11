package com.shepherdjerred.thestorm.essentials.app.store;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Which players have teleport requests to them turned off. */
public interface TpaToggleStore {

  /** Every player who turned requests off. */
  CompletableFuture<Set<UUID>> declining();

  /** Records whether {@code player} accepts requests. */
  CompletableFuture<Void> save(UUID player, boolean accepting);
}
