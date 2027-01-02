package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.core.metrics.DependencyHealth;
import java.util.concurrent.CompletableFuture;

/** Reports whether each batch reached storm-stats; undelivered events stay queued. */
public final class MonitoredStatsTransport implements StatsTransport {

  private final StatsTransport delegate;
  private final DependencyHealth health;
  private volatile boolean closed;

  public MonitoredStatsTransport(StatsTransport delegate, DependencyHealth health) {
    this.delegate = delegate;
    this.health = health;
  }

  @Override
  public CompletableFuture<Void> send(StatsWire.IngestBatch batch) {
    return delegate
        .send(batch)
        .whenComplete((done, failure) -> {
          // A refused event is a contract problem; storm-stats itself answered.
          if (failure == null || RejectedEventsException.in(failure).isPresent()) {
            health.succeeded();
          } else if (!closed) {
            // Closing cuts off a request in flight, which is not storm-stats failing.
            health.failed("queued events will retry", failure);
          }
        });
  }

  @Override
  public CompletableFuture<Boolean> supportsConnectionDiagnostics() {
    return delegate.supportsConnectionDiagnostics();
  }

  @Override
  public CompletableFuture<Boolean> supportsInsights() {
    return delegate.supportsInsights();
  }

  @Override
  public CompletableFuture<Boolean> supportsStaffEvidence() {
    return delegate.supportsStaffEvidence();
  }

  @Override
  public CompletableFuture<Boolean> supportsStaffStanding() {
    return delegate.supportsStaffStanding();
  }

  @Override
  public CompletableFuture<Boolean> supportsGameCounters() {
    return delegate.supportsGameCounters();
  }

  @Override
  public CompletableFuture<Boolean> supportsDuelMatches() {
    return delegate.supportsDuelMatches();
  }

  @Override
  public CompletableFuture<Boolean> supportsArenaRunDetails() {
    return delegate.supportsArenaRunDetails();
  }

  @Override
  public CompletableFuture<Boolean> supportsDetails() {
    return delegate.supportsDetails();
  }

  @Override
  public CompletableFuture<Boolean> supportsTownClaimLimits() {
    return delegate.supportsTownClaimLimits();
  }

  @Override
  public CompletableFuture<Boolean> supportsGateOwners() {
    return delegate.supportsGateOwners();
  }

  @Override
  public CompletableFuture<Boolean> supportsRwfKills() {
    return delegate.supportsRwfKills();
  }

  @Override
  public CompletableFuture<Boolean> supportsTradeShops() {
    return delegate.supportsTradeShops();
  }

  @Override
  public CompletableFuture<Boolean> supportsSeasonalResults() {
    return delegate.supportsSeasonalResults();
  }

  @Override
  public CompletableFuture<Boolean> supportsTownVisits() {
    return delegate.supportsTownVisits();
  }

  @Override
  public CompletableFuture<Boolean> supportsRecipes() {
    return delegate.supportsRecipes();
  }

  @Override
  public void close() {
    closed = true;
    delegate.close();
  }
}
