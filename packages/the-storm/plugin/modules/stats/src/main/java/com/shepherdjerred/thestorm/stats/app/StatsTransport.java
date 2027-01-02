package com.shepherdjerred.thestorm.stats.app;

import java.util.concurrent.CompletableFuture;

/** Asynchronous HTTP batch delivery port to {@code storm-stats}. */
public interface StatsTransport extends AutoCloseable {

  CompletableFuture<Void> send(StatsWire.IngestBatch batch);

  default CompletableFuture<Boolean> supportsConnectionDiagnostics() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsInsights() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsStaffEvidence() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsStaffStanding() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsGameCounters() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsDetails() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsTownClaimLimits() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsDuelMatches() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsArenaRunDetails() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsGateOwners() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsRwfKills() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsTradeShops() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsSeasonalResults() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsTownVisits() {
    return CompletableFuture.completedFuture(false);
  }

  default CompletableFuture<Boolean> supportsRecipes() {
    return CompletableFuture.completedFuture(false);
  }

  @Override
  void close();
}
