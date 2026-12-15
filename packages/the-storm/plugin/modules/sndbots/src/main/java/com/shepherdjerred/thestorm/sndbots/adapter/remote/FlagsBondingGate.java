package com.shepherdjerred.thestorm.sndbots.adapter.remote;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import com.shepherdjerred.thestorm.core.flags.FlagsClient;
import com.shepherdjerred.thestorm.sndbots.app.BondingGate;
import java.net.URI;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;

/**
 * Evaluates the managed {@code the-storm-sndbots-bonding-enabled} flag without blocking Paper's
 * main thread. The flag is server-wide, evaluated with the rwf world as context, and defaults on in
 * production when the flag provider is temporarily unavailable. The identifier is checked against
 * the shared flag inventory at build time.
 */
public final class FlagsBondingGate implements BondingGate {

  private static final String FLAG_KEY = "the-storm-sndbots-bonding-enabled";

  private final FlagsClient client;
  private final String world;
  private volatile boolean lastKnown;

  /**
   * @param base the Flags server address
   * @param deployment the Flags deployment ({@code <catalog>/<stage>})
   * @param world the rwf world, sent as evaluation context
   */
  public FlagsBondingGate(URI base, String deployment, String world) {
    this.client = new FlagsClient(base, deployment);
    this.world = world;
    this.lastKnown = "prod".equals(client.stage());
  }

  @Override
  public CompletableFuture<Boolean> enabled() {
    return client
        .evaluateCompatible(FLAG_KEY, "the-storm-rwfbots-bonding-enabled", Map.of("world", world))
        .thenApply(value -> {
          lastKnown = value;
          return value;
        })
        .exceptionally(failure -> {
          var cause = FlagProviderUnavailableException.unwrap(failure);
          if ("prod".equals(client.stage()) && cause instanceof FlagProviderUnavailableException) {
            System.getLogger(FlagsBondingGate.class.getName())
                .log(
                    System.Logger.Level.WARNING,
                    "Flag provider unavailable; retaining the last value or prod default for"
                        + " {0}",
                    FLAG_KEY);
            return lastKnown;
          }
          throw new CompletionException(cause);
        });
  }

  @Override
  public void close() {
    client.close();
  }
}
