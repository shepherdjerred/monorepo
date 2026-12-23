package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Denial;
import com.shepherdjerred.thestorm.towns.domain.protection.DenialThrottle;
import com.shepherdjerred.thestorm.towns.domain.protection.FriendNotice;
import com.shepherdjerred.thestorm.towns.domain.protection.OwnerAlerts;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.InstantSource;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/** Towns messages in the house style, and denial notices rate-limited per player. */
final class Notices {

  static final String LABEL = TownsCopy.labelTowns();
  static final String PROTECTION = TownsCopy.labelProtection();
  static final String LOCKS = TownsCopy.labelLocks();
  static final String PVP = TownsCopy.labelPvp();

  /** How often the same denial is repeated to a visitor and to an owner. */
  record Rates(DenialThrottle visitors, OwnerAlerts owners) {}

  /** The clock denials are stamped with, and the thread their messages return on. */
  record Clock(InstantSource time, Scheduler scheduler) {}

  /** Who can be told, and where a denial is written. */
  record Delivery(
      Server server, PlayerDirectory directory, Services services, ComponentLogger logger) {}

  private final TownsState state;
  private final DenialCounts counts;
  private final DenialThrottle throttle;
  private final OwnerAlerts owners;
  private final InstantSource time;
  private final Scheduler scheduler;
  private final Server server;
  private final PlayerDirectory directory;
  private final Services services;
  private final ComponentLogger logger;

  Notices(TownsState state, Rates rates, Clock clock, Delivery delivery) {
    this.state = state;
    this.counts =
        new DenialCounts(
            delivery.services(), state, clock.time(), rates.visitors().cooldownMillis());
    this.throttle = rates.visitors();
    this.owners = rates.owners();
    this.time = clock.time();
    this.scheduler = clock.scheduler();
    this.server = delivery.server();
    this.directory = delivery.directory();
    this.services = delivery.services();
    this.logger = delivery.logger();
  }

  static Component info(String message) {
    return info(LABEL, message);
  }

  static Component info(String label, String message) {
    return HouseStyle.info(label, Component.text(message));
  }

  static Component success(String message) {
    return success(LABEL, message);
  }

  static Component success(String label, String message) {
    return HouseStyle.success(label, Component.text(message));
  }

  static Component error(String message) {
    return error(LABEL, message);
  }

  static Component error(String label, String message) {
    return HouseStyle.error(label, Component.text(message));
  }

  /**
   * Tells {@code player} why they were stopped, unless they were just told the same thing. The
   * message is rendered now, while the town it names certainly exists, and sent on the next tick,
   * after the listener has cancelled the event.
   */
  void denied(Player player, Denial denial) {
    counts.denied(denial);
    tell(player, denial);
  }

  /**
   * As {@link #denied}, without counting: for a refusal the caller counts itself, such as a pickup
   * the server retries every tick.
   */
  void tell(Player player, Denial denial) {
    if (!throttle.shouldTell(player.getUniqueId(), denial, time.millis())) {
      return;
    }
    if (denial instanceof Denial.ByTown(var townId, var action)) {
      var town = state.town(townId);
      if (town.isPresent() && FriendNotice.shouldAlert(town.get(), player.getUniqueId(), action)) {
        tellFriend(player, town.get(), action);
        return;
      }
    }
    if (denial instanceof Denial.PrivatePickup pickup) {
      tellPrivatePickup(player, pickup);
      return;
    }
    var message = render(denial);
    scheduler.runOnMainThread(() -> player.sendMessage(message));
  }

  /** Where refusals the towns module makes are counted. */
  DenialCounts counts() {
    return counts;
  }

  void forget(Player player) {
    throttle.forget(player.getUniqueId());
    owners.forget(player.getUniqueId());
  }

  private void tellFriend(Player visitor, Town town, Action action) {
    logDenial(visitor, town, action);
    var lookup = directory.byId(town.owner());
    var _ =
        lookup.whenCompleteAsync(
            (found, failure) -> {
              if (!visitor.isOnline()) {
                return;
              }
              if (failure != null || found == null || found.isEmpty()) {
                logger.error(
                    "Camp owner {} is missing from the player directory", town.owner(), failure);
                visitor.sendMessage(render(new Denial.ByTown(town.id(), action)));
                return;
              }
              var ownerAccount = found.orElseThrow().lastName();
              visitor.sendMessage(error(FriendNotice.visitor(town, action, ownerAccount)));
              var owner = server.getPlayer(town.owner());
              if (owner == null || !owner.isOnline()) {
                return;
              }
              if (!owners.shouldTell(owner.getUniqueId(), visitor.getUniqueId(), time.millis())) {
                return;
              }
              var visitorName =
                  services
                      .find(Nicknames.class)
                      .map(nicknames -> nicknames.display(visitor.getUniqueId(), visitor.getName()))
                      .orElseGet(visitor::getName);
              owner.sendMessage(info(FriendNotice.owner(town, action, visitorName)));
            },
            scheduler.mainThread());
  }

  /**
   * Tells {@code visitor} whose items they may not pick up, by the keeper's account name, and logs
   * it as {@code pickup-denied}. Both happen once per throttle window, like any denial.
   */
  private void tellPrivatePickup(Player visitor, Denial.PrivatePickup denial) {
    var town =
        state
            .town(denial.townId())
            .orElseThrow(
                () -> new IllegalStateException("claim held by unknown town " + denial.townId()));
    var keeper = denial.resident().orElseGet(town::owner);
    var at = Guard.position(visitor);
    logger.info(
        "pickup-denied {} {} {} {} {} {}",
        visitor.getName(),
        town.name(),
        Guard.world(at).getName(),
        at.getBlockX(),
        at.getBlockY(),
        at.getBlockZ());
    var _ =
        directory
            .byId(keeper)
            .whenCompleteAsync(
                (found, failure) -> {
                  if (!visitor.isOnline()) {
                    return;
                  }
                  if (failure != null || found == null || found.isEmpty()) {
                    logger.error(
                        "Claim keeper {} is missing from the player directory", keeper, failure);
                    visitor.sendMessage(render(denial));
                    return;
                  }
                  visitor.sendMessage(
                      error(PROTECTION, privatePickup(found.orElseThrow().lastName())));
                },
                scheduler.mainThread());
  }

  /** What a player who may not pick up items here is told, naming whose items they are. */
  static String privatePickup(String keeper) {
    return TownsCopy.denialPrivatePickup(keeper);
  }

  private void logDenial(Player visitor, Town town, Action action) {
    var at = visitor.getLocation();
    var world = at == null ? null : at.getWorld();
    if (at == null || world == null) {
      logger.info("player-denied {} {} {} unknown", visitor.getName(), action, town.name());
      return;
    }
    logger.info(
        "player-denied {} {} {} {} {} {} {}",
        visitor.getName(),
        action,
        town.name(),
        world.getName(),
        at.getBlockX(),
        at.getBlockY(),
        at.getBlockZ());
  }

  Component render(Denial denial) {
    return switch (denial) {
      case Denial.ByTown(var townId, var action) ->
          error(LABEL, TownsCopy.denialByTown(townName(townId), verb(action)));
      case Denial.AsGuest(var townId, var action) ->
          error(LABEL, TownsCopy.denialAsGuest(townName(townId), verb(action)));
      case Denial.ByRegion(var region, var action) ->
          error(PROTECTION, TownsCopy.denialByRegion(region, verb(action)));
      case Denial.NoPvp() -> error(PVP, TownsCopy.denialNoPvp());
      case Denial.YourPvpIsOff() -> error(PVP, TownsCopy.denialYourPvpOff());
      case Denial.TheirPvpIsOff() -> error(PVP, TownsCopy.denialTheirPvpOff());
      case Denial.NotYourPet() -> error(PROTECTION, TownsCopy.denialNotYourPet());
      case Denial.Locked() -> error(LOCKS, TownsCopy.denialLocked());
      case Denial.PrivatePickup(var townId, _) ->
          error(PROTECTION, privatePickup(townName(townId)));
    };
  }

  private String townName(UUID townId) {
    return state
        .town(townId)
        .orElseThrow(() -> new IllegalStateException("claim held by unknown town " + townId))
        .name();
  }

  static String verb(Action action) {
    return switch (action) {
      case BUILD -> TownsCopy.denialVerbBuild();
      case BREAK -> TownsCopy.denialVerbBreak();
      case INTERACT, INTERACT_ENTITY -> TownsCopy.denialVerbInteract();
      case OPEN_CONTAINER -> TownsCopy.denialVerbOpenContainer();
      case USE_REDSTONE -> TownsCopy.denialVerbUseRedstone();
      case DAMAGE_ENTITY -> TownsCopy.denialVerbDamageEntity();
      case PLACE_ENTITY -> TownsCopy.denialVerbPlaceEntity();
      case ATTACK_PLAYER -> TownsCopy.denialVerbAttackPlayer();
      case TELEPORT_INTO -> TownsCopy.denialVerbTeleportInto();
      case SET_HOME -> TownsCopy.denialVerbSetHome();
    };
  }
}
