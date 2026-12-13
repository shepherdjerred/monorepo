package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.core.players.Humans;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerJoinEvent;

/** Cancels all item movement in Skills Chest GUIs and routes valid clicks to {@link SkillMenus}. */
public final class SkillMenuListener implements Listener {

  private final SkillMenus menus;

  public SkillMenuListener(SkillMenus menus) {
    this.menus = menus;
  }

  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    if (Humans.isHuman(event.getPlayer())) {
      menus.recoverGiftClaims(event.getPlayer());
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onInventoryClick(InventoryClickEvent event) {
    var top = event.getView().getTopInventory();
    if (!(top.getHolder() instanceof SkillMenuHolder holder)) {
      return;
    }
    event.setCancelled(true);
    int rawSlot = event.getRawSlot();
    if (rawSlot < 0 || rawSlot >= top.getSize()) {
      return;
    }
    if (event.getWhoClicked() instanceof Player player) {
      menus.handleClick(player, holder, rawSlot);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onInventoryDrag(InventoryDragEvent event) {
    if (event.getView().getTopInventory().getHolder() instanceof SkillMenuHolder) {
      event.setCancelled(true);
    }
  }
}
