package com.shepherdjerred.thestorm.returning.app;

import com.shepherdjerred.thestorm.returning.domain.LegacyGrant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Durable staff grants. Futures complete off the main thread. */
public interface LegacyGrants {

  /** Every grant. */
  CompletableFuture<List<LegacyGrant>> all();

  /** Saves {@code grant}; false if the player already had one, which is left unchanged. */
  CompletableFuture<Boolean> grant(LegacyGrant grant);

  /** Removes {@code player}'s grant; false if they had none. */
  CompletableFuture<Boolean> revoke(UUID player);
}
