package com.shepherdjerred.thestorm.world.adapter.remote;

import com.shepherdjerred.thestorm.core.flags.FlagsClient;
import com.shepherdjerred.thestorm.world.domain.SimulationGovernor.EmergencySettings;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jspecify.annotations.Nullable;

/**
 * Runtime switches for the survival governor. The governor starts on and its emergency trials start
 * off. A failed read keeps the last answer. All requests run off the main thread.
 */
public final class FlagsSimulationGate implements AutoCloseable {

  static final String FLAG_KEY = "the-storm-simulation-governor-enabled";
  static final String EMERGENCY_DISTANCE_FLAG = "the-storm-emergency-simulation-distance-enabled";
  static final String EMERGENCY_MONSTER_CAP_FLAG = "the-storm-emergency-monster-cap-enabled";
  private static final Duration REFRESH_EVERY = Duration.ofSeconds(15);
  private static final Map<String, String> FLAG_CONTEXT = Map.of("server", "tsmc");

  private final FlagsClient client;
  private final AtomicBoolean enabled = new AtomicBoolean(true);
  private final AtomicBoolean emergencyDistance = new AtomicBoolean();
  private final AtomicBoolean emergencyMonsterCap = new AtomicBoolean();
  private @Nullable CompletableFuture<Void> inflight;
  private Instant nextRefresh = Instant.EPOCH;

  public FlagsSimulationGate(URI base, String deployment) {
    client = new FlagsClient(base, deployment);
  }

  public boolean enabled() {
    return enabled.get();
  }

  public EmergencySettings emergencySettings() {
    return new EmergencySettings(emergencyDistance.get(), emergencyMonsterCap.get());
  }

  /** Main thread only. */
  public void refresh(Instant now) {
    if ((inflight != null && !inflight.isDone()) || now.isBefore(nextRefresh)) {
      return;
    }
    nextRefresh = now.plus(REFRESH_EVERY);
    inflight =
        CompletableFuture.allOf(
            refreshFlag(FLAG_KEY, enabled),
            refreshFlag(EMERGENCY_DISTANCE_FLAG, emergencyDistance),
            refreshFlag(EMERGENCY_MONSTER_CAP_FLAG, emergencyMonsterCap));
  }

  private CompletableFuture<Void> refreshFlag(String key, AtomicBoolean target) {
    return client
        .evaluate(key, FLAG_CONTEXT)
        .thenAccept(value -> {
          if (value != null) {
            target.set(value);
          }
        });
  }

  @Override
  public void close() {
    client.close();
  }
}
