package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.towns.app.TownVisitStore;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.visit.TownVisit;
import java.time.Duration;
import java.time.InstantSource;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Notes who visits each town, by looking at where everyone is twice a minute. Someone counts once
 * they are in the same town on two looks in a row, so passing through or flying over doesn't. Main
 * thread only.
 */
public final class VisitWatch {

  static final Duration PERIOD = Duration.ofSeconds(30);

  /** Where players are, and which town that is. Sealed worlds have no visits. */
  public record Places(Server server, TownsState state, SealedWorlds sealed) {}

  private final Places places;
  private final TownVisitStore store;
  private final InstantSource time;
  private final Logger logger;
  private Map<UUID, UUID> last = Map.of();
  private volatile @Nullable LocalDate openWeek;

  public VisitWatch(Places places, TownVisitStore store, InstantSource time, Logger logger) {
    this.places = places;
    this.store = store;
    this.time = time;
    this.logger = logger;
  }

  public Cancellable start(Scheduler scheduler) {
    return scheduler.repeatOnMainThread(PERIOD, PERIOD, this::look);
  }

  void look() {
    var now = time.instant();
    var week = TownVisit.weekOf(now);
    if (!week.equals(openWeek)) {
      log(store.finishBefore(week, now).thenRun(() -> openWeek = week));
    }
    var current = new HashMap<UUID, UUID>();
    for (var player : places.server().getOnlinePlayers()) {
      visiting(player).ifPresent(town -> current.put(player.getUniqueId(), town));
    }
    var visits = new HashSet<TownVisit>();
    current.forEach((player, town) -> {
      if (town.equals(last.get(player))) {
        visits.add(new TownVisit(town, player));
      }
    });
    last = current;
    if (!visits.isEmpty()) {
      log(store.record(week, visits));
    }
  }

  private Optional<UUID> visiting(Player player) {
    var at = Objects.requireNonNull(player.getLocation());
    var world = player.getWorld();
    if (!GameCounters.countable(player) || places.sealed().isSealed(world)) {
      return Optional.empty();
    }
    var land =
        places.state().landAt(world.getName(), at.getBlockX(), at.getBlockY(), at.getBlockZ());
    return land.underlyingLand() instanceof Land.TownLand(var claim)
        ? places
            .state()
            .town(claim.townId())
            .filter(town -> TownVisit.counts(town, player.getUniqueId()))
            .map(town -> town.id())
        : Optional.empty();
  }

  private void log(CompletableFuture<Void> saving) {
    var _ =
        saving.exceptionally(failure -> {
          logger.error("Could not save town visits", failure);
          return null;
        });
  }
}
