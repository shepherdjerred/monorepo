package com.shepherdjerred.thestorm.world.adapter.remote;

import com.shepherdjerred.thestorm.core.flags.FlagsClient;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jspecify.annotations.Nullable;

/**
 * The survival governor's flag. It starts on, which is the flag's default, and a failed read keeps
 * the last answer. Calls return immediately; the flags request runs off the main thread.
 */
public final class FlagsSimulationGate implements AutoCloseable {

  static final String FLAG_KEY = "the-storm-simulation-governor-enabled";
  private static final Duration REFRESH_EVERY = Duration.ofSeconds(15);

  private final FlagsClient client;
  private final AtomicBoolean enabled = new AtomicBoolean(true);
  private @Nullable CompletableFuture<Boolean> inflight;
  private Instant nextRefresh = Instant.EPOCH;

  public FlagsSimulationGate(URI base, String deployment) {
    client = new FlagsClient(base, deployment);
  }

  public boolean enabled() {
    return enabled.get();
  }

  /** Main thread only. */
  public void refresh(Instant now) {
    if ((inflight != null && !inflight.isDone()) || now.isBefore(nextRefresh)) {
      return;
    }
    nextRefresh = now.plus(REFRESH_EVERY);
    inflight =
        client
            .evaluate(FLAG_KEY, Map.of("server", "tsmc"))
            .whenComplete((value, failure) -> {
              if (failure == null && value != null) {
                enabled.set(value);
              }
            });
  }

  @Override
  public void close() {
    client.close();
  }
}
