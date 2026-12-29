package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics.Counter;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Act;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Land;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Reason;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Denial;
import com.shepherdjerred.thestorm.towns.domain.protection.RefusalWindow;
import com.shepherdjerred.thestorm.towns.domain.town.TownKind;
import java.time.InstantSource;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Entity;
import org.bukkit.inventory.Inventory;
import org.jspecify.annotations.Nullable;

/**
 * Counts each refusal the towns module makes in core's {@link ProtectionDenials}, once and with the
 * rule that fired. A refusal a player acts out once (building, opening, attacking) counts each
 * time. A refused pickup or item move, which the server retries every tick, counts once per window
 * for each spot: a player and the block their item lies on, or a pair of containers and the reason.
 * Main thread only.
 */
final class DenialCounts {

  /** How long a machine stuck against one rule counts as one refusal: one storm-stats window. */
  private static final long TRANSFER_WINDOW_MILLIS = 5 * 60 * 1000L;

  static final String LOCK_TRANSFER_METRIC = "thestorm_towns_lock_transfer_refusals_total";
  static final String REDSTONE_REFUSAL_METRIC = "thestorm_towns_redstone_refusals_total";

  private record PickupSpot(
      UUID player, UUID world, int x, int y, int z, ProtectionDenials.Key key) {}

  private record TransferSpot(String site, ProtectionDenials.Key key) {}

  private record RedstoneSpot(
      String site, LockAccess.RedstoneRefusal refusal, ProtectionDenials.Key key) {}

  private final Services services;
  private final TownsState state;
  private final InstantSource time;
  private final RefusalWindow pickups;
  private final RefusalWindow transfers = new RefusalWindow(TRANSFER_WINDOW_MILLIS);
  private final RefusalWindow redstones = new RefusalWindow(TRANSFER_WINDOW_MILLIS);
  private final @Nullable Counter lockTransferRefusals;
  private final @Nullable Counter redstoneRefusals;

  /**
   * @param pickupWindowMillis how long one player refused items on one block counts once: the
   *     denial message cooldown, so a count matches a line the player could have been told
   */
  DenialCounts(Services services, TownsState state, InstantSource time, long pickupWindowMillis) {
    this.services = services;
    this.state = state;
    this.time = time;
    this.pickups = new RefusalWindow(pickupWindowMillis);
    var metrics = services.find(GameMetrics.class).orElse(null);
    this.lockTransferRefusals =
        metrics == null
            ? null
            : metrics.counter(
                LOCK_TRANSFER_METRIC,
                "Lock-stopped item transfers by refusal reason and endpoint materials.",
                List.of("reason", "source_material", "destination_material"));
    this.redstoneRefusals =
        metrics == null
            ? null
            : metrics.counter(
                REDSTONE_REFUSAL_METRIC,
                "Lock-stopped redstone machine activations by refusal reason and material.",
                List.of("reason", "material"));
  }

  /** Counts a refusal the player acted out once, such as a block they could not break. */
  void denied(Denial denial) {
    record(key(state, denial));
  }

  /**
   * Counts {@code player} refused {@code item}, once per pickup window for that block. A refusal
   * that is not a pickup rule ({@link Denial.ByTown} or {@link Denial.ByRegion} deciding a kept
   * item) counts as a pickup by that rule.
   */
  void pickupRefused(UUID player, Entity item, Denial denial) {
    var rule = key(state, denial);
    var key = new ProtectionDenials.Key(Act.PICKUP, rule.reason(), rule.land());
    var at = Guard.position(item);
    var spot =
        new PickupSpot(
            player, item.getWorld().getUID(), at.getBlockX(), at.getBlockY(), at.getBlockZ(), key);
    if (pickups.counts(spot, time.millis())) {
      record(key);
    }
  }

  /** Counts a lock stopping the item move at {@code site}, once per transfer window. */
  void lockMoveRefused(
      String site,
      LockAccess.TransferRefusal refusal,
      String sourceMaterial,
      String destinationMaterial) {
    var reason =
        switch (refusal) {
          case OTHER_OWNER -> Reason.OTHER_OWNER;
          case NO_PLACER -> Reason.NO_PLACER;
          case OTHER_PLACER -> Reason.OTHER_PLACER;
        };
    var key = new ProtectionDenials.Key(Act.ITEM_TRANSFER, reason, Land.NONE);
    if (transfers.counts(new TransferSpot(site, key), time.millis())) {
      record(key);
      if (lockTransferRefusals != null) {
        lockTransferRefusals.increment(
            refusal.name().toLowerCase(Locale.ROOT),
            sourceMaterial.toLowerCase(Locale.ROOT),
            destinationMaterial.toLowerCase(Locale.ROOT));
      }
    }
  }

  /**
   * Counts a lock stopping redstone from running the machine at {@code site}, once per transfer
   * window.
   */
  void redstoneRefused(
      String site,
      LockAccess.RedstoneRefusal refusal,
      Material material,
      com.shepherdjerred.thestorm.towns.domain.land.Land land) {
    var key = new ProtectionDenials.Key(Act.USE_REDSTONE, Reason.LOCKED, land(land));
    if (redstones.counts(new RedstoneSpot(site, refusal, key), time.millis())) {
      record(key);
      if (redstoneRefusals != null) {
        redstoneRefusals.increment(
            refusal.name().toLowerCase(Locale.ROOT), material.name().toLowerCase(Locale.ROOT));
      }
    }
  }

  /**
   * Counts items kept from crossing a border at {@code site}, once per transfer window. {@code
   * protectedLand} is the land the rule kept them in or out of.
   */
  void borderMoveRefused(
      String site, com.shepherdjerred.thestorm.towns.domain.land.Land protectedLand) {
    transferRefused(
        site, new ProtectionDenials.Key(Act.ITEM_TRANSFER, Reason.BORDER, land(protectedLand)));
  }

  /** The two ends of an item move, as a transfer spot: each end's world and block. */
  static String site(Inventory source, Inventory destination) {
    return end(source.getLocation()) + " -> " + end(destination.getLocation());
  }

  private static String end(@Nullable Location at) {
    if (at == null || at.getWorld() == null) {
      return "nowhere";
    }
    return at.getWorld().getName()
        + " "
        + at.getBlockX()
        + " "
        + at.getBlockY()
        + " "
        + at.getBlockZ();
  }

  private void transferRefused(String site, ProtectionDenials.Key key) {
    if (transfers.counts(new TransferSpot(site, key), time.millis())) {
      record(key);
    }
  }

  private void record(ProtectionDenials.Key key) {
    ProtectionDenials.record(services, key.act(), key.reason(), key.land());
  }

  static ProtectionDenials.Key key(TownsState state, Denial denial) {
    return switch (denial) {
      case Denial.ByTown(var townId, var action) ->
          new ProtectionDenials.Key(act(action), Reason.CLAIM, townLand(state, townId));
      case Denial.AsGuest(var townId, var action) ->
          new ProtectionDenials.Key(act(action), Reason.CLAIM, townLand(state, townId));
      case Denial.ByRegion(_, var action) ->
          new ProtectionDenials.Key(act(action), Reason.REGION, Land.REGION);
      case Denial.NoPvp() ->
          new ProtectionDenials.Key(Act.ATTACK_PLAYER, Reason.PVP_OFF_HERE, Land.NONE);
      case Denial.YourPvpIsOff() ->
          new ProtectionDenials.Key(Act.ATTACK_PLAYER, Reason.ATTACKER_PVP_OFF, Land.NONE);
      case Denial.TheirPvpIsOff() ->
          new ProtectionDenials.Key(Act.ATTACK_PLAYER, Reason.VICTIM_PVP_OFF, Land.NONE);
      case Denial.NotYourPet() ->
          new ProtectionDenials.Key(Act.DAMAGE_ENTITY, Reason.OTHERS_PET, Land.NONE);
      case Denial.Locked() -> new ProtectionDenials.Key(Act.LOCK, Reason.LOCKED, Land.NONE);
      case Denial.PrivatePickup(var townId, _) ->
          new ProtectionDenials.Key(Act.PICKUP, Reason.PRIVATE_PICKUP, townLand(state, townId));
    };
  }

  private static Land townLand(TownsState state, UUID townId) {
    return state
        .town(townId)
        .map(town -> town.kind() == TownKind.CAMP ? Land.CAMP : Land.TOWN)
        .orElse(Land.UNKNOWN);
  }

  private Land land(com.shepherdjerred.thestorm.towns.domain.land.Land land) {
    return switch (land) {
      case com.shepherdjerred.thestorm.towns.domain.land.Land.Wilderness() -> Land.NONE;
      case com.shepherdjerred.thestorm.towns.domain.land.Land.TownLand(var claim) ->
          townLand(state, claim.townId());
      case com.shepherdjerred.thestorm.towns.domain.land.Land.RegionLand _,
          com.shepherdjerred.thestorm.towns.domain.land.Land.ParcelLand _,
          com.shepherdjerred.thestorm.towns.domain.land.Land.WorkLand _ ->
          Land.REGION;
      case com.shepherdjerred.thestorm.towns.domain.land.Land.HeritageLand(_, _, var underlying) ->
          land(underlying);
    };
  }

  private static Act act(Action action) {
    return switch (action) {
      case BUILD -> Act.BUILD;
      case BREAK -> Act.BREAK;
      case INTERACT -> Act.INTERACT;
      case OPEN_CONTAINER -> Act.OPEN_CONTAINER;
      case USE_REDSTONE -> Act.USE_REDSTONE;
      case DAMAGE_ENTITY -> Act.DAMAGE_ENTITY;
      case INTERACT_ENTITY -> Act.INTERACT_ENTITY;
      case PLACE_ENTITY -> Act.PLACE_ENTITY;
      case ATTACK_PLAYER -> Act.ATTACK_PLAYER;
      case TELEPORT_INTO -> Act.TELEPORT_INTO;
      case SET_HOME -> Act.SET_HOME;
    };
  }
}
