package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerInteractEvent;

/**
 * Right-clicking, punching and stepping on blocks: containers, doors, switches, redstone, beds,
 * cake, and tools that change the block they are used on; trampling farmland and turtle eggs and
 * pressing plates and tripwires; punching out fire and the dragon egg.
 */
final class InteractListener implements Listener {

  private final Guard guard;
  private final BlockKinds kinds;
  private final LockGuard locks;

  InteractListener(Guard guard, BlockKinds kinds, LockGuard locks) {
    this.guard = guard;
    this.kinds = kinds;
    this.locks = locks;
  }

  @EventHandler(priority = EventPriority.LOW)
  void onInteract(PlayerInteractEvent event) {
    var block = event.getClickedBlock();
    if (block == null) {
      return;
    }
    switch (event.getAction()) {
      case RIGHT_CLICK_BLOCK -> rightClick(event, block);
      case PHYSICAL -> step(event, block);
      case LEFT_CLICK_BLOCK -> punch(event, block);
      case LEFT_CLICK_AIR, RIGHT_CLICK_AIR -> {
        // Nothing in the world is touched.
      }
    }
  }

  private void rightClick(PlayerInteractEvent event, Block block) {
    var player = event.getPlayer();
    var land = guard.land(block);
    var use = kinds.use(block.getType());
    // A registered Stargate may consume its button without powering it. The late handler
    // denies any remaining button use, after the gate has checked its registry and access.
    var travelButton =
        land.restrictsPublicInteractions() && kinds.subject(block.getType()) == Subject.BUTTON;
    if (use.isPresent() && !travelButton && !mayUse(event, block, use.get())) {
      event.setUseInteractedBlock(Event.Result.DENY);
      event.setUseItemInHand(Event.Result.DENY);
      return;
    }
    // Bed and anchor explosions have no player source in BlockExplodeEvent. Paper has no
    // reliable bed-explosion query for every dimension and biome, so protect every use but
    // sleeping in a place's own bed, in a world where players sleep.
    if (canExplodeWhenUsed(block)
        && !isBedForGuests(block, land)
        && !guard.permits(player, new Act(Action.BUILD, Subject.BLOCK), land)) {
      event.setUseInteractedBlock(Event.Result.DENY);
      event.setUseItemInHand(Event.Result.DENY);
      return;
    }
    var item = event.getItem();
    if (item == null || !kinds.changesBlocks(item.getType())) {
      return;
    }
    var build = new Act(Action.BUILD, kinds.subject(block.getType()));
    // Opening an allowed door with an axe in hand should not also complain about the axe.
    var allowed =
        use.isPresent()
            ? guard.permitsQuietly(player, build, land)
            : guard.permits(player, build, land);
    if (!allowed) {
      event.setUseItemInHand(Event.Result.DENY);
    }
  }

  /** Let registered shop and lift handlers consume their signs before denying vanilla block use. */
  @EventHandler(priority = EventPriority.HIGHEST)
  void onOtherBlockUse(PlayerInteractEvent event) {
    var block = event.getClickedBlock();
    if (block == null
        || event.getAction() != org.bukkit.event.block.Action.RIGHT_CLICK_BLOCK
        || event.useInteractedBlock() == Event.Result.DENY) return;
    var land = guard.land(block);
    if (!land.restrictsPublicInteractions()) return;
    var use = kinds.use(block.getType());
    if (use.isPresent()) {
      if (use.get().subject() == Subject.BUTTON && !mayUse(event, block, use.get())) {
        event.setUseInteractedBlock(Event.Result.DENY);
        event.setUseItemInHand(Event.Result.DENY);
      }
    } else if (!guard.permitsQuietly(
        event.getPlayer(), new Act(Action.INTERACT, kinds.subject(block.getType())), land)) {
      event.setUseInteractedBlock(Event.Result.DENY);
    }
  }

  private static boolean isBedForGuests(Block block, Land land) {
    return land.isPlace()
        && org.bukkit.Tag.BEDS.isTagged(block.getType())
        && block.getWorld().getEnvironment() == org.bukkit.World.Environment.NORMAL;
  }

  private static boolean canExplodeWhenUsed(Block block) {
    return block.getType() == Material.RESPAWN_ANCHOR
        || org.bukkit.Tag.BEDS.isTagged(block.getType());
  }

  /**
   * A double chest opens only if the player may open both halves, and a shelf only if they may open
   * every shelf it swaps items with.
   */
  private boolean mayUse(PlayerInteractEvent event, Block block, Act use) {
    var player = event.getPlayer();
    if (!mayUseBlock(player, block, use)) {
      return false;
    }
    if (use.subject() == Subject.DOOR
        && Doors.otherHalf(block).filter(half -> !mayUseBlock(player, half, use)).isPresent()) {
      return false;
    }
    var partner = Chests.partner(block);
    if (partner.isPresent() && !mayUseBlock(player, partner.get(), use)) {
      return false;
    }
    for (var shelf : Chests.shelfChain(block)) {
      if (!mayUseBlock(player, shelf, use)) {
        return false;
      }
    }
    return true;
  }

  private boolean mayUseBlock(org.bukkit.entity.Player player, Block block, Act use) {
    var land = guard.land(block);
    // On claims an existing lock governs opening. Unlocked containers still
    // follow the claim's access rules.
    return (use.action() == Action.OPEN_CONTAINER
            && kinds.isLockable(block.getType())
            && land instanceof Land.TownLand
            && LockGuard.container(block).stream().anyMatch(part -> locks.lockOf(part) != null))
        || guard.permits(player, use, land);
  }

  private void step(PlayerInteractEvent event, Block block) {
    if (block.getType() == Material.FARMLAND && guard.land(block) instanceof Land.HeritageLand) {
      event.setUseInteractedBlock(Event.Result.DENY);
      return;
    }
    kinds
        .step(block.getType())
        .filter(act -> !guard.permitsQuietly(event.getPlayer(), act, guard.land(block)))
        .ifPresent(act -> event.setUseInteractedBlock(Event.Result.DENY));
  }

  private void punch(PlayerInteractEvent event, Block block) {
    var fire = block.getRelative(event.getBlockFace());
    var punchesFire = isFire(fire.getType());
    if (!punchesFire && block.getType() != Material.DRAGON_EGG) {
      return;
    }
    var target = punchesFire ? fire : block;
    var act = new Act(Action.BREAK, Subject.BLOCK);
    if (!guard.permits(event.getPlayer(), act, guard.land(target))) {
      event.setUseInteractedBlock(Event.Result.DENY);
    }
  }

  private static boolean isFire(Material type) {
    return type == Material.FIRE || type == Material.SOUL_FIRE;
  }
}
