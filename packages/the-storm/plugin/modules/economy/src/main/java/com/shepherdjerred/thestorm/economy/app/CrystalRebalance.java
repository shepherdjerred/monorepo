package com.shepherdjerred.thestorm.economy.app;

import java.time.Instant;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;

/** Durable cutover marker for prices and rewards stored outside the economy tables. */
public interface CrystalRebalance {
  CompletableFuture<Optional<Instant>> appliedAt();
}
