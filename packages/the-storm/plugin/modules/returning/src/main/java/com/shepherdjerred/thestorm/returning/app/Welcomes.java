package com.shepherdjerred.thestorm.returning.app;

import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Which legacy players were welcomed back. Futures complete off the main thread. */
public interface Welcomes {

  /** Whether {@code player} was already welcomed back. */
  CompletableFuture<Boolean> welcomed(UUID player);

  /** Records that {@code player} was welcomed back at {@code at}; a second record is ignored. */
  CompletableFuture<Void> record(UUID player, Instant at);

  /** Forgets {@code player}'s welcome, so a reset account is welcomed again. */
  CompletableFuture<Void> reset(UUID player);
}
