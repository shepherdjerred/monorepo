package com.shepherdjerred.thestorm.world.adapter.remote;

import com.shepherdjerred.thestorm.core.flags.FlagsClient;
import com.shepherdjerred.thestorm.world.app.MerchantGate;
import java.net.URI;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Evaluates the managed merchant flag without blocking Paper's main thread. */
public final class FlagsMerchantGate implements MerchantGate, AutoCloseable {

  private static final String FLAG_KEY = "the-storm-merchant-enabled";

  private final FlagsClient client;

  public FlagsMerchantGate(URI base, String deployment) {
    client = new FlagsClient(base, deployment);
  }

  @Override
  public CompletableFuture<Boolean> enabled(UUID player) {
    return client.evaluate(FLAG_KEY, Map.of("user", player.toString(), "world", "world"));
  }

  @Override
  public void close() {
    client.close();
  }
}
