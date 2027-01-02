package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.TileState;
import org.bukkit.block.data.Openable;
import org.bukkit.block.data.type.Switch;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerInteractEvent;

/** Right-clicks with a movement item in hand. */
final class UseListener implements Listener {

  private final GearRuntime runtime;
  private final GearItems items;
  private final Hooks hooks;

  UseListener(GearRuntime runtime, GearItems items, Hooks hooks) {
    this.runtime = runtime;
    this.items = items;
    this.hooks = hooks;
  }

  /** A click on air arrives cancelled, so only an explicit refusal of the item counts. */
  @EventHandler(priority = EventPriority.HIGH)
  void onUse(PlayerInteractEvent event) {
    if (!event.getAction().isRightClick() || event.getHand() == null) {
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
    if (!gear.kind().isHook()) {
      return;
    }
    event.setUseItemInHand(Event.Result.DENY);
    if (!runtime.works(player)) {
      runtime.refuse(player, SkygearCopy.refusedHere());
    } else {
      hooks.use(player, gear.kind());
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
}
