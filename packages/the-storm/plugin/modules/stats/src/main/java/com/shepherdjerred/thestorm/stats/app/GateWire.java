package com.shepherdjerred.thestorm.stats.app;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead.NetworkSummary;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jspecify.annotations.Nullable;

/** Stargate networks, and whose gates each holds, as storm-stats takes them. */
public final class GateWire {
  /** The contract's {@code maxGateOwners}. */
  public static final int MAX_OWNERS = 200;

  /** {@code newestBuiltAt} is null when none of these gates has a recorded build time. */
  public record Owner(String ownerUuid, int gates, @Nullable String newestBuiltAt) {}

  public record NetworkHeader(
      String name, String kind, @Nullable String ownerName, @Nullable String townName) {}

  /** {@code gateOwners} is null, and left out of the JSON, when it is not known. */
  public record Network(
      @JsonUnwrapped NetworkHeader header,
      int gateCount,
      @JsonInclude(JsonInclude.Include.NON_NULL) @Nullable List<Owner> gateOwners) {
    public Network {
      gateOwners = gateOwners == null ? null : List.copyOf(gateOwners);
    }
  }

  private final StatsService service;
  private final AtomicBoolean ownersSupported = new AtomicBoolean();

  GateWire(StatsService service) {
    this.service = service;
  }

  /** One yes from storm-stats is enough, so a failed request later does not drop the owners. */
  CompletableFuture<List<NetworkSummary>> read(StargateStatsRead gates) {
    var ready =
        ownersSupported.get()
            ? CompletableFuture.completedFuture(true)
            : service.supports(StatsTransport::supportsGateOwners);
    return ready.thenCompose(supported -> {
      ownersSupported.compareAndSet(false, supported);
      return gates.networks();
    });
  }

  List<Network> toWire(
      List<NetworkSummary> networks, Map<UUID, String> playerNames, Map<UUID, String> townNames) {
    var withOwners = ownersSupported.get();
    return networks.stream()
        .map(network -> {
          var owner = network.ownerUuid();
          var town = network.townId();
          return new Network(
              new NetworkHeader(
                  network.name(),
                  network.kind(),
                  owner == null ? null : SeasonalWire.resolvePlayerName(owner, playerNames),
                  town == null ? null : townNames.get(town)),
              network.gateCount(),
              withOwners ? owners(network) : null);
        })
        .toList();
  }

  /** Null, which storm-stats reads as unknown, instead of a list too short to be true. */
  private static @Nullable List<Owner> owners(NetworkSummary network) {
    if (network.gates().size() > MAX_OWNERS) return null;
    return network.gates().stream()
        .map(owner ->
            new Owner(
                owner.owner().toString(),
                owner.gates(),
                owner.newestBuiltAt() == null ? null : owner.newestBuiltAt().toString()))
        .toList();
  }
}
