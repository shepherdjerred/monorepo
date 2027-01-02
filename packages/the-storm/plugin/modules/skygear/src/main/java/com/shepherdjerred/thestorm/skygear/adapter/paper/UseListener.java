package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import java.util.Objects;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.TileState;
import org.bukkit.block.data.Openable;
import org.bukkit.block.data.type.Switch;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;

/** Right-clicks with a movement item in hand. */
final class UseListener implements Listener {

  private final GearRuntime runtime;
  private final GearItems items;
  private final Uses uses;

  /** What each item does. */
  record Uses(Hooks hooks, BuildUse builds, Updrafts updrafts) {}

  UseListener(GearRuntime runtime, GearItems items, Uses uses) {
    this.runtime = runtime;
    this.items = items;
    this.uses = uses;
  }

  /** A click on air arrives cancelled, so only an explicit refusal of the item counts. */
  @EventHandler(priority = EventPriority.HIGH)
  void onUse(PlayerInteractEvent event) {
    var hand = event.getHand();
    if (!event.getAction().isRightClick() || hand == null) {
      return;
    }
    var found = items.read(event.getItem());
    if (found.isEmpty()) {
      return;
    }
    var gear = found.orElseThrow();
    var block = Optional.ofNullable(event.getClickedBlock());
    var player = event.getPlayer();
    var opens =
        block.filter(UseListener::opens).isPresent()
            && event.useInteractedBlock() != Event.Result.DENY
            && !player.isSneaking();
    if (opens || (block.isPresent() && event.useItemInHand() == Event.Result.DENY)) {
      return;
    }
    if (!(gear.kind().isHook()
        || gear.kind().isDeployed()
        || gear.kind() == GearKind.UPDRAFT_JAR)) {
      return;
    }
    event.setUseItemInHand(Event.Result.DENY);
    if (!runtime.works(player)) {
      runtime.refuse(player, SkygearCopy.refusedHere());
    } else if (gear.kind().isHook()) {
      uses.hooks().use(player, gear.kind());
    } else if (gear.kind().isBridge()) {
      uses.builds().bridge(player, gear);
    } else if (gear.kind() == GearKind.UPDRAFT_VENT) {
      uses.builds().vent(player, gear, space(event, block));
    } else {
      open(player, hand);
    }
  }

  /** Whether a click on this block is for the block: chests, signs, doors, levers and the like. */
  private static boolean opens(Block block) {
    var data = block.getBlockData();
    return data instanceof Openable
        || data instanceof Switch
        || block.getType() == Material.CRAFTING_TABLE
        || block.getState(false) instanceof TileState;
  }

  private static Optional<Block> space(PlayerInteractEvent event, Optional<Block> clicked) {
    return clicked.map(
        block -> block.isReplaceable() ? block : block.getRelative(event.getBlockFace()));
  }

  private void open(Player player, EquipmentSlot hand) {
    var inventory = player.getInventory();
    var held = Objects.requireNonNull(inventory.getItem(hand));
    inventory.setItem(hand, held.asQuantity(held.getAmount() - 1));
    uses.updrafts().open(player);
  }
}
