package com.shepherdjerred.thestorm.core.metrics;

import com.shepherdjerred.thestorm.core.module.Services;

/**
 * Live Simple Voice Chat counts published by the {@code voice} module and sampled by {@code stats}
 * for Prometheus. Thread-safe.
 */
@FunctionalInterface
public interface VoiceTelemetry {

  /** Point-in-time voice chat totals. */
  record Snapshot(int connectedPlayers, int activeGroups) {
    public static final Snapshot EMPTY = new Snapshot(0, 0);
  }

  /** Current voice chat counts. */
  Snapshot snapshot();

  /** Resolves the voice module's telemetry if enabled, otherwise returns zeroed snapshots. */
  static VoiceTelemetry from(Services services) {
    return () ->
        services.find(VoiceTelemetry.class).map(VoiceTelemetry::snapshot).orElse(Snapshot.EMPTY);
  }
}
