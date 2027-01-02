package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.skygear.app.SkygearStore;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore.Traveller;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Who had their free charm, and whose charm is recharging. Main thread only. */
final class Travellers {

  private final GearRuntime runtime;
  private final SkygearStore store;
  private final Map<UUID, Traveller> known = new HashMap<>();
  private boolean loaded;

  Travellers(GearRuntime runtime, SkygearStore store) {
    this.runtime = runtime;
    this.store = store;
  }

  void load(List<Traveller> stored) {
    stored.forEach(traveller -> known.put(traveller.player(), traveller));
    loaded = true;
  }

  boolean loaded() {
    return loaded;
  }

  private Traveller of(UUID player) {
    return known.getOrDefault(player, new Traveller(player, false, Instant.EPOCH));
  }

  /** How long until a charm can save {@code player} again. */
  Duration recharge(UUID player) {
    var left = Duration.between(runtime.now(), of(player).charmReadyAt());
    return left.isNegative() ? Duration.ZERO : left;
  }

  boolean gifted(UUID player) {
    return of(player).gifted();
  }

  void charmReadyAt(UUID player, Instant ready) {
    save(new Traveller(player, of(player).gifted(), ready));
  }

  void gave(UUID player) {
    save(new Traveller(player, true, of(player).charmReadyAt()));
  }

  private void save(Traveller traveller) {
    known.put(traveller.player(), traveller);
    var _ = store.save(traveller).whenComplete((_, failure) -> runtime.report(failure));
  }

  /** Forgets {@code player} here; the store forgets them with their bridges and vents. */
  CompletableFuture<Void> reset(UUID player) {
    known.remove(player);
    return store.reset(player);
  }
}
