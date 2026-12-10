package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.stats.app.FirstPlayedRead;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Server;

/**
 * Reads {@link org.bukkit.OfflinePlayer#getFirstPlayed()} on the compute pool. For an offline
 * player Paper loads the saved player data file to answer, which must stay off the main thread; it
 * does not touch world state. Paper reports {@code 0} when it has no first-join time.
 */
public final class PaperFirstPlayedRead implements FirstPlayedRead {

  private final Server server;
  private final ComputePool compute;

  public PaperFirstPlayedRead(Server server, ComputePool compute) {
    this.server = server;
    this.compute = compute;
  }

  @Override
  public CompletableFuture<Optional<Instant>> firstPlayed(UUID playerUuid) {
    return compute.submit(() -> toInstant(server.getOfflinePlayer(playerUuid).getFirstPlayed()));
  }

  static Optional<Instant> toInstant(long firstPlayedMs) {
    return firstPlayedMs > 0 ? Optional.of(Instant.ofEpochMilli(firstPlayedMs)) : Optional.empty();
  }
}
