package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.towns.app.ArenaTntPlacement;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import io.papermc.paper.event.block.PlayerShearBlockEvent;
import io.papermc.paper.event.player.PlayerFlowerPotManipulateEvent;
import io.papermc.paper.event.player.PlayerInsertLecternBookEvent;
import io.papermc.paper.event.player.PlayerLecternPageChangeEvent;
import io.papermc.paper.event.player.PlayerOpenSignEvent;
import java.util.List;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.Directional;
import org.bukkit.entity.Hanging;
import org.bukkit.entity.Player;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.CauldronLevelChangeEvent;
import org.bukkit.event.block.SignChangeEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;
import org.bukkit.event.player.PlayerHarvestBlockEvent;
import org.bukkit.event.player.PlayerTakeLecternBookEvent;
import org.bukkit.util.BoundingBox;

/**
 * Players changing blocks directly: breaking, placing (including beds and doors that fill two
 * blocks), buckets, signs, lecterns, flower pots, shearing, harvesting and cauldrons.
 */
final class BlockListener implements Listener {

  private final Guard guard;
  private final BlockKinds kinds;
  private final GuestBuilds guestBuilds;
  private final Services services;

  BlockListener(Guard guard, BlockKinds kinds, GuestBuilds guestBuilds, Services services) {
    this.guard = guard;
    this.kinds = kinds;
    this.guestBuilds = guestBuilds;
    this.services = services;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onBreak(BlockBreakEvent event) {
    var block = event.getBlock();
    var player = event.getPlayer();
    // A guest builder may take back a block they placed themselves, nothing else of the town's.
    if (!guestOwnBlock(player, block)) {
      check(event, player, new Act(Action.BREAK, kinds.subject(block.getType())), block);
    }
    if (!event.isCancelled() && !mayDropSupported(player, block)) {
      event.setCancelled(true);
    }
  }

  private boolean guestOwnBlock(Player player, Block block) {
    return guestOwnBlock(player, block, guard.land(block));
  }

  private boolean guestOwnBlock(Player player, Block block, Land land) {
    return guard.isGuest(player, land) && player.getUniqueId().equals(guestBuilds.placedBy(block));
  }

  /**
   * Remembers a guest's placements, so only those blocks may be broken by the guest later. Whoever
   * places it, a new block first clears the old mark: a torch that dropped with its support leaves
   * one behind.
   */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPlaced(BlockPlaceEvent event) {
    if (!event.canBuild()) return;
    for (var replaced : replaced(event)) {
      var block = replaced.getBlock();
      guestBuilds.forget(block);
      if (guard.isGuest(event.getPlayer(), guard.land(block))
          && !guestBuilds.record(block, event.getPlayer().getUniqueId())) {
        throw new IllegalStateException("Guest placement exceeded checked capacity");
      }
    }
  }

  /** Whoever broke it, the block is gone and so is any guest's mark on it. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBroken(BlockBreakEvent event) {
    guestBuilds.forget(event.getBlock());
  }

  /**
   * Breaking a block drops what hangs on it: torches, signs, buttons and ladders beside it and item
   * frames and paintings on it. On a border those can be on someone else's land, so they must be
   * the player's to break too. Hanging entities need their own permission even when every
   * neighboring block belongs to the same land.
   */
  private boolean mayDropSupported(Player player, Block block) {
    var own = guard.land(block);
    for (var face : Redstone.FACES) {
      var neighbour = block.getRelative(face);
      var type = neighbour.getType();
      if (!mayDependOnSupport(neighbour, face)) continue;
      var land = guard.land(neighbour);
      // The same town can have different rights on adjacent claims and different guest marks
      // on every block, including two blocks within the very same claim.
      if (!(land.underlyingLand() instanceof Land.TownLand) && land.sameOwnerAs(own)) continue;
      if (!guestOwnBlock(player, neighbour, land)
          && !guard.permits(player, new Act(Action.BREAK, kinds.subject(type)), land)) {
        return false;
      }
    }
    return mayDropHanging(player, block);
  }

  private static boolean mayDependOnSupport(Block neighbour, BlockFace face) {
    var type = neighbour.getType();
    if (type.isAir() || neighbour.isLiquid()) return false;
    if (Tag.DOORS.isTagged(type)) return face == BlockFace.UP;
    if (type.isSolid()) return false;
    if (type == Material.TORCH || type == Material.SOUL_TORCH || type == Material.REDSTONE_TORCH)
      return face == BlockFace.UP;
    return true;
  }

  private boolean mayDropHanging(Player player, Block block) {
    var center = block.getLocation().add(0.5, 0.5, 0.5);
    for (var hanging : block.getWorld().getNearbyEntitiesByType(Hanging.class, center, 4.5)) {
      var act = new Act(Action.DAMAGE_ENTITY, EntityKinds.subject(hanging).orElse(Subject.ENTITY));
      if (backingBlock(hanging.getBoundingBox(), hanging.getAttachedFace(), block.getBoundingBox())
          && !guard.permits(player, act, guard.land(hanging))) {
        return false;
      }
    }
    return true;
  }

  /** A painting can use several backing blocks; test its whole occupied support plane. */
  static boolean backingBlock(BoundingBox hanging, BlockFace attached, BoundingBox block) {
    return hanging
        .clone()
        .shift(attached.getModX(), attached.getModY(), attached.getModZ())
        .overlaps(block);
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    if (arenaTnt(event)) return;
    var player = event.getPlayer();
    var guests = new java.util.ArrayList<Block>();
    for (var state : replaced(event)) {
      var block = state.getBlock();
      var land = guard.land(block);
      if (!guard.place(player, new Act(Action.BUILD, kinds.subject(block.getType())), land)
          || !mayJoin(player, block)
          || (kinds.isRedstone(block.getType())
              && !mayWire(player, block, event.getBlockAgainst()))) {
        event.setCancelled(true);
        return;
      }
      if (guard.isGuest(player, land)) {
        if (!state.getType().isAir() && !guestOwnBlock(player, block, land)) {
          player.sendMessage(Notices.error(TownsCopy.accessPlaceOnly()));
          event.setCancelled(true);
          return;
        }
        guests.add(block);
      }
    }
    if (!guests.isEmpty() && !guestBuilds.canRecord(guests)) {
      player.sendMessage(Notices.error(TownsCopy.accessMarkLimit()));
      event.setCancelled(true);
    }
  }

  private boolean arenaTnt(BlockPlaceEvent event) {
    if (event.getBlock().getType() != Material.TNT
        || !(guard.land(event.getBlock()) instanceof Land.HeritageLand(var site, _, var underlying))
        || site.profile() != com.shepherdjerred.thestorm.towns.domain.region.RegionProfile.ARENA
        || !(underlying instanceof Land.RegionLand(var region))
        || region.profile() != site.profile()) {
      return false;
    }
    return services
        .find(ArenaTntPlacement.class)
        .flatMap(placement -> placement.arena(event))
        .filter(site.id()::equals)
        .isPresent();
  }

  private static List<BlockState> replaced(BlockPlaceEvent event) {
    return event instanceof BlockMultiPlaceEvent multi
        ? multi.getReplacedBlockStates()
        : List.of(event.getBlockReplacedState());
  }

  /**
   * A chest placed beside another joins it and a shelf joins the shelves beside it; only someone
   * who may open those may join them.
   */
  private boolean mayJoin(Player player, Block block) {
    var open = new Act(Action.OPEN_CONTAINER, Subject.CONTAINER);
    var partner = Chests.partner(block);
    if (partner.isPresent() && !guard.permits(player, open, guard.land(partner.get()))) {
      return false;
    }
    if (block.getBlockData() instanceof Directional placed
        && Tag.WOODEN_SHELVES.isTagged(block.getType())) {
      for (var shelf : Chests.shelvesBeside(block, placed.getFacing())) {
        if (!guard.permits(player, open, guard.land(shelf))) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * A redstone component or power source may only go where the player may change the redstone of
   * every block it could power, directly or through one block: every block within two steps
   * (Manhattan distance 2) of it, and the six around the block it is attached to. Otherwise a lever
   * in the wilderness drives a town's pistons, or a torch under a block beside the border powers a
   * town's door through it.
   */
  private boolean mayWire(Player player, Block block, Block against) {
    var wire = new Act(Action.USE_REDSTONE, Subject.REDSTONE_COMPONENT);
    for (var dx = -2; dx <= 2; dx++) {
      for (var dy = -2; dy <= 2; dy++) {
        for (var dz = -2; dz <= 2; dz++) {
          if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) <= 2
              && !guard.permits(player, wire, guard.land(block.getRelative(dx, dy, dz)))) {
            return false;
          }
        }
      }
    }
    for (var face : Redstone.FACES) {
      if (!guard.permits(player, wire, guard.land(against.getRelative(face)))) {
        return false;
      }
    }
    return true;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onSignChange(SignChangeEvent event) {
    check(event, event.getPlayer(), new Act(Action.BUILD, Subject.SIGN), event.getBlock());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onOpenSign(PlayerOpenSignEvent event) {
    if (event.getCause() == PlayerOpenSignEvent.Cause.INTERACT) {
      check(
          event,
          event.getPlayer(),
          new Act(Action.BUILD, Subject.SIGN),
          event.getSign().getBlock());
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onBucketEmpty(PlayerBucketEmptyEvent event) {
    check(
        event,
        event.getPlayer(),
        new Act(Action.BUILD, Subject.BLOCK),
        event.getBlock().getRelative(event.getBlockFace()));
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onBucketFill(PlayerBucketFillEvent event) {
    check(event, event.getPlayer(), new Act(Action.BREAK, Subject.BLOCK), event.getBlock());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onTakeBook(PlayerTakeLecternBookEvent event) {
    var lectern = event.getLectern();
    // Paper marks the lectern nullable; without one there is no block to protect.
    if (lectern == null) return;
    check(
        event,
        event.getPlayer(),
        new Act(Action.OPEN_CONTAINER, Subject.LECTERN),
        lectern.getBlock());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onInsertBook(PlayerInsertLecternBookEvent event) {
    check(
        event,
        event.getPlayer(),
        new Act(Action.OPEN_CONTAINER, Subject.LECTERN),
        event.getBlock());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onTurnPage(PlayerLecternPageChangeEvent event) {
    var lectern = event.getLectern();
    if (lectern == null) return;
    check(
        event,
        event.getPlayer(),
        new Act(Action.USE_REDSTONE, Subject.LECTERN),
        lectern.getBlock());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onFlowerPot(PlayerFlowerPotManipulateEvent event) {
    check(event, event.getPlayer(), new Act(Action.BUILD, Subject.BLOCK), event.getFlowerpot());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onShearBlock(PlayerShearBlockEvent event) {
    check(event, event.getPlayer(), new Act(Action.BUILD, Subject.BLOCK), event.getBlock());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onHarvest(PlayerHarvestBlockEvent event) {
    check(
        event, event.getPlayer(), new Act(Action.BREAK, Subject.BLOCK), event.getHarvestedBlock());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onCauldron(CauldronLevelChangeEvent event) {
    guard
        .culprit(event.getEntity())
        .filter(culprit ->
            !guard.permits(
                culprit, new Act(Action.BUILD, Subject.BLOCK), guard.land(event.getBlock())))
        .ifPresent(culprit -> event.setCancelled(true));
  }

  private void check(Cancellable event, Player player, Act act, Block block) {
    if (!guard.permits(player, act, guard.land(block))) {
      event.setCancelled(true);
    }
  }
}
