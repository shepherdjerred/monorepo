package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Actor;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.world.WorldEffect;
import io.papermc.paper.event.entity.ItemTransportingEntityValidateTargetEvent;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.Directional;
import org.bukkit.block.data.type.Crafter;
import org.bukkit.entity.Entity;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockDispenseEvent;
import org.bukkit.event.block.BlockFadeEvent;
import org.bukkit.event.block.BlockFertilizeEvent;
import org.bukkit.event.block.BlockFormEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockGrowEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockRedstoneEvent;
import org.bukkit.event.block.BlockSpreadEvent;
import org.bukkit.event.block.CrafterCraftEvent;
import org.bukkit.event.block.LeavesDecayEvent;
import org.bukkit.event.block.MoistureChangeEvent;
import org.bukkit.event.block.SpongeAbsorbEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.inventory.InventoryPickupItemEvent;
import org.bukkit.event.world.PortalCreateEvent;
import org.bukkit.event.world.StructureGrowEvent;
import org.bukkit.inventory.DoubleChestInventory;
import org.bukkit.inventory.Inventory;

/**
 * Things the world does across claim borders: pistons, fluids, hoppers and other item moves, copper
 * golems, dispensers, sponges, growth, bone meal and spreading blocks. Fluid flow and item moves
 * fire constantly, so they cost two in-memory land lookups and nothing else.
 */
final class WorldListener implements Listener {

  private static final Act OPEN = new Act(Action.OPEN_CONTAINER, Subject.CONTAINER);

  private final Guard guard;
  private final BlockKinds kinds;
  private final Redstone redstone;
  private final Placers placers;

  private final Drops drops;

  WorldListener(Guard guard, BlockKinds kinds, Placers placers, Drops drops) {
    this.drops = drops;
    this.guard = guard;
    this.kinds = kinds;
    this.placers = placers;
    this.redstone = new Redstone(guard, kinds);
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onFlow(BlockFromToEvent event) {
    if (!guard.flows(WorldEffect.FLUID_FLOW, event.getBlock(), event.getToBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onDecay(LeavesDecayEvent event) {
    event.setCancelled(!naturalChange(event.getBlock()));
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onFade(BlockFadeEvent event) {
    event.setCancelled(!naturalChange(event.getBlock()));
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onForm(BlockFormEvent event) {
    event.setCancelled(!naturalChange(event.getBlock()));
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onGrowth(BlockGrowEvent event) {
    var block = event.getBlock();
    var effect =
        block.getBlockData() instanceof org.bukkit.block.data.Ageable
                && (org.bukkit.Tag.CROPS.isTagged(block.getType())
                    || block.getType() == Material.NETHER_WART
                    || block.getType() == Material.COCOA
                    || block.getType() == Material.SWEET_BERRY_BUSH)
                && event.getNewState().getType() == block.getType()
            ? WorldEffect.CROP_GROWTH
            : WorldEffect.NATURAL_CHANGE;
    event.setCancelled(!guard.flows(effect, block, block));
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onMoisture(MoistureChangeEvent event) {
    var block = event.getBlock();
    var effect =
        block.getType() == Material.FARMLAND && event.getNewState().getType() == Material.FARMLAND
            ? WorldEffect.SOIL_MOISTURE
            : WorldEffect.NATURAL_CHANGE;
    event.setCancelled(!guard.flows(effect, block, block));
  }

  private boolean naturalChange(Block block) {
    var land = guard.land(block);
    return Guard.flows(WorldEffect.NATURAL_CHANGE, land, land);
  }

  /** A hopper and its source must share an owner. Never automate recovery of a protected drop. */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPickup(InventoryPickupItemEvent event) {
    var item = event.getItem();
    var source = guard.land(item);
    var destination = event.getInventory();
    if (!(source instanceof Land.Wilderness)
        && (drops.kept(item) || !cartMayLoad(destination, source))) {
      event.setCancelled(true);
      return;
    }
    for (var endpoint : Chests.locations(destination)) {
      if (!Guard.flows(WorldEffect.ITEM_TRANSFER, source, guard.land(endpoint))) {
        event.setCancelled(true);
        return;
      }
    }
  }

  /**
   * Items move only within one owner's land. Both halves of a double chest count, so a hopper under
   * the wild half of a chest that straddles a border cannot drain the claimed half.
   */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onItemMove(InventoryMoveItemEvent event) {
    var source = event.getSource();
    var destination = event.getDestination();
    if (source instanceof DoubleChestInventory || destination instanceof DoubleChestInventory) {
      refusedHalves(source, destination).ifPresent(land -> refuse(event, land));
      return;
    }
    // The common case, a hopper and a single container: two land lookups, no collections.
    var from = source.getLocation();
    var to = destination.getLocation();
    // An inventory with no place in the world, such as a plugin's menu, has no land.
    if (from == null || to == null) {
      return;
    }
    var fromLand = guard.land(from);
    var toLand = guard.land(to);
    if (!Guard.flows(WorldEffect.ITEM_TRANSFER, fromLand, toLand)) {
      refuse(event, guarded(fromLand, toLand));
      return;
    }
    if (!(fromLand instanceof Land.Wilderness) && !cartMayLoad(destination, fromLand)) {
      refuse(event, fromLand);
    }
  }

  /** Stops the move and counts it against {@code guarded}, the land the border rule kept. */
  private void refuse(InventoryMoveItemEvent event, Land guarded) {
    event.setCancelled(true);
    guard
        .counts()
        .borderMoveRefused(DenialCounts.site(event.getSource(), event.getDestination()), guarded);
  }

  /** The land a border refusal protects: where the items came from, unless that is wilderness. */
  private static Land guarded(Land from, Land to) {
    return from instanceof Land.Wilderness ? to : from;
  }

  /**
   * A hopper or chest minecart loading from protected land is judged by where it was placed too,
   * not only where it stands: otherwise a cart rolled in on rails from outside fills up under a
   * town's chest and rolls away. Outsiders cannot place carts on a town's land, so a cart placed
   * there is the town's. A cart put down elsewhere by a player who may open that land's containers
   * loads too, so an owner's own cart rolled home from the wilderness works. Only asked when the
   * source is protected land.
   */
  private boolean cartMayLoad(Inventory destination, Land fromLand) {
    if (!(destination.getHolder(false) instanceof Entity cart)
        || Guard.flows(WorldEffect.ITEM_TRANSFER, fromLand, guard.land(Origins.of(cart)))) {
      return true;
    }
    var placer = placers.placedBy(cart);
    return placer != null && guard.permitsQuietly(Actor.player(placer), OPEN, fromLand);
  }

  /** The land a double chest's move would cross out of or into, or empty when it may move. */
  private Optional<Land> refusedHalves(Inventory source, Inventory destination) {
    for (var from : Chests.locations(source)) {
      var fromLand = guard.land(from);
      if (!(fromLand instanceof Land.Wilderness) && !cartMayLoad(destination, fromLand)) {
        return Optional.of(fromLand);
      }
      for (var to : Chests.locations(destination)) {
        var toLand = guard.land(to);
        if (!Guard.flows(WorldEffect.ITEM_TRANSFER, fromLand, toLand)) {
          return Optional.of(guarded(fromLand, toLand));
        }
      }
    }
    return Optional.empty();
  }

  @EventHandler(priority = EventPriority.LOW)
  void onCopperGolemTarget(ItemTransportingEntityValidateTargetEvent event) {
    var golem = guard.land(Origins.of(event.getEntity()));
    var target = event.getBlock();
    var blocked =
        !Guard.flows(WorldEffect.ITEM_TRANSFER, golem, guard.land(target))
            || Chests.partner(target)
                .filter(half -> !Guard.flows(WorldEffect.ITEM_TRANSFER, golem, guard.land(half)))
                .isPresent();
    if (blocked) {
      event.setAllowed(false);
    }
  }

  /**
   * Redstone from another owner's land cannot open a door, trapdoor or fence gate: a torch in the
   * wild beside a town's door, or beside a block next to it, would otherwise open it.
   */
  @EventHandler(priority = EventPriority.LOW)
  void onRedstone(BlockRedstoneEvent event) {
    if (event.getNewCurrent() <= event.getOldCurrent()) {
      return;
    }
    var block = event.getBlock();
    if (kinds.opensWithRedstone(block.getType()) && redstone.foreignPower(block)) {
      event.setNewCurrent(event.getOldCurrent());
    }
  }

  /**
   * A portal generated in claimed land needs the arriving player to be allowed to build there;
   * portals nobody is behind are never generated inside claims or regions.
   */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPortal(PortalCreateEvent event) {
    var blocks = event.getBlocks();
    if (blocks.isEmpty()) {
      return;
    }
    var entity = event.getEntity();
    var player = guard.culprit(entity);
    var from = entity != null ? guard.land(entity) : guard.land(blocks.getFirst());
    var build = new Act(Action.BUILD, Subject.BLOCK);
    for (var block : blocks) {
      var land = guard.land(block);
      var allowed =
          player.isPresent()
              ? guard.permitsQuietly(player.get(), build, land)
              : Guard.flows(WorldEffect.PORTAL_CREATION, from, land);
      if (!allowed) {
        event.setCancelled(true);
        return;
      }
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPistonExtend(BlockPistonExtendEvent event) {
    var piston = event.getBlock();
    var direction = event.getDirection();
    var moved = new ArrayList<Block>(event.getBlocks());
    moved.add(piston.getRelative(direction));
    if (redstone.foreignPistonPower(piston) || !pistonMay(guard.land(piston), moved, direction)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPistonRetract(BlockPistonRetractEvent event) {
    var from = guard.land(event.getBlock());
    var direction = event.getDirection();
    if (redstone.foreignPistonPower(event.getBlock())
        || !pistonMay(from, event.getBlocks(), direction)
        || !pistonMay(from, event.getBlocks(), direction.getOppositeFace())) {
      event.setCancelled(true);
    }
  }

  /**
   * Every moved block must be allowed both where it is and where it goes, and a moved power source
   * (a redstone block, an observer) must not end up touching other owners' protected land, which it
   * would then power.
   */
  private boolean pistonMay(Land from, List<Block> blocks, BlockFace direction) {
    for (var block : blocks) {
      var destination = block.getRelative(direction);
      if (!Guard.flows(WorldEffect.PISTON, from, guard.land(block))
          || !Guard.flows(WorldEffect.PISTON, from, guard.land(destination))
          || (kinds.isRedstone(block.getType()) && touchesOtherProtectedLand(destination, from))) {
        return false;
      }
    }
    return true;
  }

  private boolean touchesOtherProtectedLand(Block block, Land own) {
    for (var face : Redstone.FACES) {
      var land = guard.land(block.getRelative(face));
      if (!(land instanceof Land.Wilderness) && !land.sameOwnerAs(own)) {
        return true;
      }
    }
    return false;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onCraft(CrafterCraftEvent event) {
    var crafter = event.getBlock();
    var facing =
        switch (((Crafter) crafter.getBlockData()).getOrientation()) {
          case DOWN_EAST, DOWN_NORTH, DOWN_SOUTH, DOWN_WEST -> BlockFace.DOWN;
          case UP_EAST, UP_NORTH, UP_SOUTH, UP_WEST -> BlockFace.UP;
          case WEST_UP -> BlockFace.WEST;
          case EAST_UP -> BlockFace.EAST;
          case NORTH_UP -> BlockFace.NORTH;
          case SOUTH_UP -> BlockFace.SOUTH;
        };
    if (!guard.flows(WorldEffect.ITEM_TRANSFER, crafter, crafter.getRelative(facing)))
      event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onDispense(BlockDispenseEvent event) {
    var dispenser = event.getBlock();
    if (dispenser.getBlockData() instanceof Directional directional
        && !guard.flows(
            WorldEffect.DISPENSE, dispenser, dispenser.getRelative(directional.getFacing()))) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onSponge(SpongeAbsorbEvent event) {
    var from = guard.land(event.getBlock());
    event
        .getBlocks()
        .removeIf(water -> !Guard.flows(WorldEffect.FLUID_FLOW, from, guard.land(water)));
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onGrow(StructureGrowEvent event) {
    var from = guard.land(event.getLocation());
    var player = event.getPlayer();
    if (player != null && !guard.permits(player, new Act(Action.BUILD, Subject.BLOCK), from)) {
      event.setCancelled(true);
      return;
    }
    keepAllowed(event.getBlocks(), WorldEffect.TREE_GROWTH, from);
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onFertilize(BlockFertilizeEvent event) {
    var from = guard.land(event.getBlock());
    var player = event.getPlayer();
    if (player != null && !guard.permits(player, new Act(Action.BUILD, Subject.BLOCK), from)) {
      event.setCancelled(true);
      return;
    }
    keepAllowed(event.getBlocks(), WorldEffect.BONEMEAL_SPREAD, from);
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onSpread(BlockSpreadEvent event) {
    var effect =
        event.getSource().getType() == Material.GRASS_BLOCK
                && event.getBlock().getType() == Material.DIRT
                && event.getNewState().getType() == Material.GRASS_BLOCK
            ? WorldEffect.GRASS_REGROWTH
            : spreadOf(event.getNewState().getType());
    if (!guard.flows(effect, event.getSource(), event.getBlock())) {
      event.setCancelled(true);
    }
  }

  private void keepAllowed(List<BlockState> blocks, WorldEffect effect, Land from) {
    blocks.removeIf(block -> !Guard.flows(effect, from, guard.land(block)));
  }

  private static WorldEffect spreadOf(Material type) {
    return switch (type) {
      case FIRE, SOUL_FIRE -> WorldEffect.FIRE_SPREAD;
      case SCULK, SCULK_VEIN, SCULK_SENSOR, SCULK_SHRIEKER, SCULK_CATALYST ->
          WorldEffect.SCULK_SPREAD;
      default -> WorldEffect.BLOCK_SPREAD;
    };
  }
}
