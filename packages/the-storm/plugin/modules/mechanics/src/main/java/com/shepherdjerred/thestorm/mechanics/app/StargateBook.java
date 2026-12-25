package com.shepherdjerred.thestorm.mechanics.app;

import com.shepherdjerred.thestorm.mechanics.domain.stargate.NetworkAccess;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.Stargate;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateNetwork;
import java.util.ArrayList;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.Executor;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

/**
 * Serializes changes and publishes them only after the durable write succeeds. Main thread only.
 */
public final class StargateBook {
  public static final int MAX_ALWAYS_OPEN_PER_PLAYER = 4;

  public static final class AlwaysOpenLimitException extends IllegalArgumentException {
    private static final long serialVersionUID = 1L;

    public AlwaysOpenLimitException() {
      super("A player can own at most four always-open Stargates");
    }
  }

  /** The owner already holds as many gates as their Mechanic level allows. */
  public static final class GateLimitException extends IllegalArgumentException {
    private static final long serialVersionUID = 1L;

    public GateLimitException(int limit) {
      super("This player can own at most " + limit + " Stargates");
    }
  }

  private final StargateStore store;
  private final Executor mainThread;
  private StargateStore.@Nullable Snapshot snapshot;
  private @Nullable StargateRegistry registry;
  private boolean busy;

  public StargateBook(StargateStore store, Executor mainThread) {
    this.store = store;
    this.mainThread = mainThread;
  }

  /** Before loading completes, interactions must fail closed. */
  public boolean ready() {
    return registry != null && !busy;
  }

  /** The last committed state remains available to protect existing structures during saves. */
  public java.util.Optional<StargateRegistry> committed() {
    return java.util.Optional.ofNullable(registry);
  }

  public StargateRegistry registry() {
    if (!ready()) {
      throw new IllegalStateException("Stargates are loading or saving");
    }
    return java.util.Objects.requireNonNull(registry);
  }

  public CompletableFuture<Void> load() {
    if (snapshot != null || busy) {
      return CompletableFuture.failedFuture(
          new IllegalStateException("Stargates already loaded or loading"));
    }
    busy = true;
    return store
        .load()
        .handleAsync(
            (loaded, failure) -> {
              try {
                if (failure != null) throw new CompletionException(failure);
                var validated = new StargateRegistry(loaded);
                snapshot = loaded;
                registry = validated;
                return null;
              } finally {
                busy = false;
              }
            },
            mainThread);
  }

  public CompletableFuture<Void> createNetwork(StargateNetwork network) {
    var current = current();
    var networks = new ArrayList<>(current.networks());
    networks.add(network);
    return save(
        new StargateStore.Snapshot(networks, current.gates()), () -> store.createNetwork(network));
  }

  /** Adds a gate unless its owner already holds {@code limit}; existing gates always stay. */
  public CompletableFuture<Void> createGate(Stargate gate, int limit) {
    var current = current();
    checkGateCapacity(current, gate, limit);
    checkAlwaysOpenCapacity(current, gate);
    var gates = new ArrayList<>(current.gates());
    gates.add(gate);
    return save(
        new StargateStore.Snapshot(current.networks(), gates), () -> store.createGate(gate));
  }

  /**
   * World definitions publish immediately; the database write only refreshes their search index.
   */
  public CompletableFuture<Void> recoverWorldGate(StargateNetwork network, Stargate gate) {
    var current = current();
    var networks = new ArrayList<>(current.networks());
    if (registry().network(network.id()).isEmpty()) {
      if (!(network.access() instanceof NetworkAccess.Public))
        throw new IllegalArgumentException(
            "private network access requires its durable membership");
      networks.add(network);
    }
    var gates = new ArrayList<>(current.gates());
    gates.removeIf(old -> old.id().equals(gate.id()));
    gates.add(gate);
    var next = new StargateStore.Snapshot(networks, gates);
    var validated = new StargateRegistry(next);
    snapshot = next;
    registry = validated;
    return store.indexGate(network, gate);
  }

  /** Commit an automatically created public network and its first gate together. */
  public CompletableFuture<Void> createNetworkAndGate(
      StargateNetwork network, Stargate gate, int limit) {
    if (!network.id().equals(gate.networkId())
        || !(network.access() instanceof NetworkAccess.Public))
      throw new IllegalArgumentException("gate must belong to the new public network");
    var current = current();
    checkGateCapacity(current, gate, limit);
    checkAlwaysOpenCapacity(current, gate);
    var networks = new ArrayList<>(current.networks());
    networks.add(network);
    var gates = new ArrayList<>(current.gates());
    gates.add(gate);
    return save(
        new StargateStore.Snapshot(networks, gates),
        () -> store.createNetworkAndGate(network, gate));
  }

  /** How many gates this player owns across all networks. */
  public int gateCount(UUID owner) {
    return gateCount(current(), owner);
  }

  private static int gateCount(StargateStore.Snapshot current, UUID owner) {
    return Math.toIntExact(
        current.gates().stream().filter(gate -> gate.ownerId().equals(owner)).count());
  }

  private static void checkGateCapacity(StargateStore.Snapshot current, Stargate gate, int limit) {
    if (gateCount(current, gate.ownerId()) >= limit) throw new GateLimitException(limit);
  }

  /** Whether this player can register another always-open gate across all networks. */
  public boolean canCreateAlwaysOpen(UUID owner) {
    return alwaysOpenCount(current(), owner) < MAX_ALWAYS_OPEN_PER_PLAYER;
  }

  private static void checkAlwaysOpenCapacity(StargateStore.Snapshot current, Stargate gate) {
    if (gate.alwaysOpen() && alwaysOpenCount(current, gate.ownerId()) >= MAX_ALWAYS_OPEN_PER_PLAYER)
      throw new AlwaysOpenLimitException();
  }

  private static long alwaysOpenCount(StargateStore.Snapshot current, UUID owner) {
    return current.gates().stream()
        .filter(gate -> gate.alwaysOpen() && gate.ownerId().equals(owner))
        .count();
  }

  public CompletableFuture<Void> replaceInvitations(UUID id, Set<UUID> players) {
    var current = current();
    var invited = Set.copyOf(players);
    var networks = new ArrayList<>(current.networks());
    var index = -1;
    for (var i = 0; i < networks.size(); i++) {
      if (networks.get(i).id().equals(id)) index = i;
    }
    if (index < 0
        || !(networks.get(index).access() instanceof NetworkAccess.Private(var owner, _))) {
      throw new IllegalArgumentException("not a private Stargate network: " + id);
    }
    var old = networks.get(index);
    networks.set(
        index, new StargateNetwork(id, old.name(), new NetworkAccess.Private(owner, invited)));
    return save(
        new StargateStore.Snapshot(networks, current.gates()),
        () -> store.replaceInvitations(id, invited));
  }

  public CompletableFuture<Void> deleteGate(UUID id) {
    var current = current();
    var gates = new ArrayList<>(current.gates());
    if (!gates.removeIf(gate -> gate.id().equals(id))) {
      throw new IllegalArgumentException("unknown Stargate: " + id);
    }
    return save(
        new StargateStore.Snapshot(current.networks(), gates),
        () ->
            store
                .deleteGate(id)
                .thenApply(removed -> {
                  if (!removed) throw new IllegalStateException("stored Stargate vanished: " + id);
                  return null;
                }));
  }

  /** Removes only a private, unshared, empty capture fixture network. */
  public CompletableFuture<Void> removeCaptureNetwork(UUID player, String name) {
    if (!name.matches("cap-[a-f0-9]{10}"))
      throw new IllegalArgumentException("Not a capture network name");
    var current = current();
    var found = registry().network(name);
    if (found.isEmpty()) return CompletableFuture.completedFuture(null);
    var network = found.orElseThrow();
    if (!(network.access() instanceof NetworkAccess.Private(var owner, var invited))
        || !owner.equals(player)
        || !invited.isEmpty()
        || current.gates().stream().anyMatch(gate -> gate.networkId().equals(network.id())))
      throw new IllegalStateException(
          "Capture network is shared, belongs to another player, or still has gates");
    var networks =
        current.networks().stream()
            .filter(candidate -> !candidate.id().equals(network.id()))
            .toList();
    return save(
        new StargateStore.Snapshot(networks, current.gates()),
        () ->
            store
                .deleteEmptyNetwork(network.id())
                .thenApply(removed -> {
                  if (!removed)
                    throw new IllegalStateException("Capture network disappeared from storage");
                  return null;
                }));
  }

  /** Remove an account's gates, invitations and owned private networks atomically. */
  public CompletableFuture<Void> resetPlayer(UUID player) {
    var current = current();
    var removedNetworks =
        current.networks().stream()
            .filter(network ->
                network.access() instanceof NetworkAccess.Private(var owner, _)
                    && owner.equals(player))
            .map(StargateNetwork::id)
            .collect(java.util.stream.Collectors.toUnmodifiableSet());
    var networks =
        current.networks().stream()
            .filter(network -> !removedNetworks.contains(network.id()))
            .map(network -> {
              if (!(network.access() instanceof NetworkAccess.Private(var owner, var invited)))
                return network;
              var remaining = new java.util.HashSet<>(invited);
              remaining.remove(player);
              return new StargateNetwork(
                  network.id(), network.name(), new NetworkAccess.Private(owner, remaining));
            })
            .toList();
    var gates =
        current.gates().stream()
            .filter(gate ->
                !gate.ownerId().equals(player) && !removedNetworks.contains(gate.networkId()))
            .toList();
    return save(new StargateStore.Snapshot(networks, gates), () -> store.resetPlayer(player));
  }

  private StargateStore.Snapshot current() {
    if (!ready()) throw new IllegalStateException("Stargates are loading or saving");
    return java.util.Objects.requireNonNull(snapshot);
  }

  private CompletableFuture<Void> save(
      StargateStore.Snapshot next, Supplier<CompletableFuture<Void>> write) {
    var validated = new StargateRegistry(next);
    busy = true;
    CompletableFuture<Void> pending;
    try {
      pending = write.get();
    } catch (RuntimeException failure) {
      busy = false;
      throw failure;
    }
    return pending.handleAsync(
        (ignored, failure) -> {
          try {
            if (failure != null) throw new CompletionException(failure);
            snapshot = next;
            registry = validated;
            return null;
          } finally {
            busy = false;
          }
        },
        mainThread);
  }
}
