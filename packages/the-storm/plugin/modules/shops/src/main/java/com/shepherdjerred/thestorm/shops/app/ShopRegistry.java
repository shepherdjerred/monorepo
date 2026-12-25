package com.shepherdjerred.thestorm.shops.app;

import static java.util.Collections.unmodifiableMap;

import com.shepherdjerred.thestorm.shops.domain.shop.BlockPos;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Every sign shop, in memory, loaded from storage when the module starts. Listeners answer "is this
 * a shop?" from here on every interaction and hopper move, so they never touch the database. Main
 * thread only; the caller persists each change.
 */
public final class ShopRegistry {

  private final Map<Long, SignShop> byId = new HashMap<>();
  private final Map<BlockPos, Long> bySign = new HashMap<>();
  private final Map<BlockPos, Set<Long>> byContainer = new HashMap<>();
  private final Map<Long, String> closed = new LinkedHashMap<>();
  private long lastId;
  private boolean ready;

  /**
   * @param shops the stored shops
   * @param lastIssuedId the highest id ever issued, deleted shops included, so ids are never reused
   */
  public ShopRegistry(Collection<SignShop> shops, long lastIssuedId) {
    this.lastId = lastIssuedId;
    shops.forEach(this::add);
    this.ready = true;
  }

  /** An empty registry guarded until its stored shops have loaded. */
  public static ShopRegistry loading() {
    var registry = new ShopRegistry(List.of(), 0);
    registry.ready = false;
    return registry;
  }

  /** Atomically installs stored shops; the caller publishes readiness after reconciliation. */
  public void initialize(Collection<SignShop> shops, long lastIssuedId) {
    if (ready || !byId.isEmpty()) {
      throw new IllegalStateException("shop registry is already initialized");
    }
    var loaded = new ShopRegistry(shops, lastIssuedId);
    byId.putAll(loaded.byId);
    bySign.putAll(loaded.bySign);
    loaded.byContainer.forEach(
        (position, ids) -> byContainer.put(position, new LinkedHashSet<>(ids)));
    lastId = loaded.lastId;
  }

  public void publishReady() {
    if (ready) {
      throw new IllegalStateException("shop registry is already ready");
    }
    ready = true;
  }

  public boolean isReady() {
    return ready;
  }

  public void suspend() {
    ready = false;
  }

  /** Includes the durable world sequence when a derived database index was removed. */
  public void observeLastId(long id) {
    lastId = Math.max(lastId, id);
  }

  /** The id the next new shop gets. Ids are never reused. */
  public long nextId() {
    return lastId + 1;
  }

  /** Reserves an id before work that can yield to another shop creation. */
  public long reserveId() {
    return ++lastId;
  }

  public void add(SignShop shop) {
    if (byId.containsKey(shop.id()) || bySign.containsKey(shop.sign())) {
      throw new IllegalStateException("shop " + shop.id() + " or its sign is already registered");
    }
    byId.put(shop.id(), shop);
    bySign.put(shop.sign(), shop.id());
    shop.container()
        .ifPresent(container ->
            byContainer.computeIfAbsent(container, key -> new LinkedHashSet<>()).add(shop.id()));
    lastId = Math.max(lastId, shop.id());
  }

  /** Swaps in a changed shop with the same id, sign and container. */
  public void replace(SignShop shop) {
    var existing = byId(shop.id()).orElseThrow();
    if (!existing.sign().equals(shop.sign()) || !existing.container().equals(shop.container())) {
      throw new IllegalStateException("a shop cannot move: " + shop.id());
    }
    byId.put(shop.id(), shop);
  }

  /** Closes a shop until an admin fixes it; it stays registered and guarded but does not trade. */
  public void close(long id, String why) {
    if (!byId.containsKey(id)) {
      throw new IllegalArgumentException("no shop " + id);
    }
    retainClosure(id, why);
  }

  /** Retains a durable recovery obligation even before that shop's chunk has been discovered. */
  public void retainClosure(long id, String why) {
    if (id < 1) throw new IllegalArgumentException("invalid shop id " + id);
    observeLastId(id);
    closed.put(id, why);
  }

  /** Why a shop is closed, if it is. */
  public Optional<String> closure(long id) {
    return Optional.ofNullable(closed.get(id));
  }

  /** Reopens only the closure installed by the caller. */
  public void reopen(long id, String expectedReason) {
    closed.remove(id, expectedReason);
  }

  /** Every closed shop and why, in the order they were closed. */
  public Map<Long, String> closed() {
    return unmodifiableMap(new LinkedHashMap<>(closed));
  }

  public void remove(long id) {
    closed.remove(id);
    evict(id);
  }

  /** Drops a cached definition without forgetting why the identity must remain closed. */
  public void evict(long id) {
    var shop = byId.remove(id);
    if (shop == null) {
      return;
    }
    bySign.remove(shop.sign());
    shop.container()
        .ifPresent(container -> {
          var ids = byContainer.get(container);
          if (ids != null) {
            ids.remove(id);
            if (ids.isEmpty()) {
              byContainer.remove(container);
            }
          }
        });
  }

  /** Removes every shop owned by a reset account after storage has deleted them. */
  public void reset(UUID player) {
    shopsOf(player).forEach(shop -> remove(shop.id()));
  }

  /** Every shop. */
  public List<SignShop> all() {
    return List.copyOf(byId.values());
  }

  public Optional<SignShop> byId(long id) {
    return Optional.ofNullable(byId.get(id));
  }

  public Optional<SignShop> atSign(BlockPos sign) {
    return Optional.ofNullable(bySign.get(sign)).flatMap(this::byId);
  }

  /** The shops whose signs stand in one chunk. */
  public List<SignShop> inChunk(UUID world, int chunkX, int chunkZ) {
    return byId.values().stream()
        .filter(shop ->
            shop.sign().world().equals(world)
                && shop.sign().x() >> 4 == chunkX
                && shop.sign().z() >> 4 == chunkZ)
        .toList();
  }

  /** The shops trading from the container block at {@code container}. */
  public List<SignShop> tradingFrom(BlockPos container) {
    var ids = byContainer.get(container);
    if (ids == null) {
      return List.of();
    }
    var shops = new ArrayList<SignShop>(ids.size());
    for (var id : ids) {
      byId(id).ifPresent(shops::add);
    }
    return List.copyOf(shops);
  }

  /** How many chest shops {@code player} owns. */
  public int ownedBy(UUID player) {
    return (int) byId.values().stream().filter(shop -> shop.owner().isOwnedBy(player)).count();
  }

  /** The chest shops {@code player} owns. */
  public List<SignShop> shopsOf(UUID player) {
    return byId.values().stream().filter(shop -> shop.owner().isOwnedBy(player)).toList();
  }

  /**
   * Whether every shop on {@code container} belongs to {@code player}: true for a container with no
   * shops, false for one with an admin shop.
   */
  public boolean ownsAllOn(UUID player, BlockPos container) {
    return tradingFrom(container).stream().allMatch(shop -> shop.owner().isOwnedBy(player));
  }
}
