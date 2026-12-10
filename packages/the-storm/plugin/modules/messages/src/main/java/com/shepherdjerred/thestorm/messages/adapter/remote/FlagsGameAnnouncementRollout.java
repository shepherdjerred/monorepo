package com.shepherdjerred.thestorm.messages.adapter.remote;

import com.shepherdjerred.thestorm.core.flags.FlagsClient;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncementRollout;
import java.net.URI;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

/**
 * Evaluates the server-wide game announcement flag without blocking Paper's main thread. The
 * identifier is checked against the shared flag inventory at build time.
 */
public final class FlagsGameAnnouncementRollout implements GameAnnouncementRollout, AutoCloseable {

  private static final String FLAG_KEY = "the-storm-game-announcements-enabled";
  private final FlagsClient client;

  public FlagsGameAnnouncementRollout(URI base, String deployment) {
    this.client = new FlagsClient(base, deployment);
  }

  @Override
  public CompletableFuture<Boolean> enabled() {
    return client.evaluate(FLAG_KEY, Map.of("server", "the-storm-server"));
  }

  @Override
  public void close() {
    client.close();
  }
}
