package com.shepherdjerred.thestorm.mechanics.app;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** Read-only analytics over Stargate networks and gates for other modules. */
public interface StargateStatsRead {

  /** Summary of one Stargate network. {@code gates} has whose gates belong to it. */
  record NetworkSummary(
      String name,
      String kind,
      @Nullable UUID ownerUuid,
      @Nullable UUID townId,
      List<GateOwner> gates) {
    public NetworkSummary {
      gates = List.copyOf(gates);
    }

    public int gateCount() {
      return gates.stream().mapToInt(GateOwner::gates).sum();
    }
  }

  /**
   * How many gates one player has in a network. {@code newestBuiltAt} is null when none of them has
   * a recorded build time.
   */
  record GateOwner(UUID owner, int gates, @Nullable Instant newestBuiltAt) {}

  /** All stored Stargate networks with their gate counts, ordered by gate count descending. */
  CompletableFuture<List<NetworkSummary>> networks();

  /** Count of gates built by {@code owner} across all networks. */
  CompletableFuture<Integer> playerGateCount(UUID owner);

  /** Count of gates in town networks, keyed by town UUID. */
  CompletableFuture<Map<UUID, Integer>> townGateCounts();
}
