package com.shepherdjerred.thestorm.core.item;

import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerArmorStandManipulateEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/** Block native actions after the owning module has handled the token's intended use. */
public final class CustomItemWorldGuard implements Listener {
  private static final NamespacedKey SPELL = new NamespacedKey("thestorm", "spell");
  private static final NamespacedKey FORM = new NamespacedKey("thestorm", "spell_form");

  private static boolean readableSpell(ItemStack item) {
    var data = item.getPersistentDataContainer();
    var form = data.get(FORM, PersistentDataType.STRING);
    return item.getType() == Material.PAPER
        && data.has(SPELL, PersistentDataType.STRING)
        && ("scroll".equals(form) || "book".equals(form));
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void interact(PlayerInteractEvent event) {
    var item = event.getItem();
    if (item == null || !CustomItems.isRestricted(item)) return;
    event.setUseInteractedBlock(Event.Result.DENY);
    if (!event.getAction().isRightClick()
        || !(item.getType() == Material.WRITTEN_BOOK || readableSpell(item))) {
      event.setUseItemInHand(Event.Result.DENY);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void consume(PlayerItemConsumeEvent event) {
    var item = event.getItem();
    if (CustomItems.isRestricted(item) && !readableSpell(item)) event.setCancelled(true);
  }

  // Stop the attack before damage, knockback or on-hit effects. Spell damage isn't a hand swing.
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void attack(PrePlayerAttackEntityEvent event) {
    if (holdingToken(event.getPlayer())) event.setCancelled(true);
  }

  private static boolean holdingToken(Player player) {
    return CustomItems.isRestricted(player.getInventory().getItemInMainHand());
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void mine(BlockBreakEvent event) {
    if (holdingToken(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void place(BlockPlaceEvent event) {
    if (CustomItems.isRestricted(event.getItemInHand())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void entity(PlayerInteractEntityEvent event) {
    if (CustomItems.isRestricted(event.getPlayer().getInventory().getItem(event.getHand()))) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void entityAt(PlayerInteractAtEntityEvent event) {
    entity(event);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void stand(PlayerArmorStandManipulateEvent event) {
    if (CustomItems.isRestricted(event.getPlayerItem())) event.setCancelled(true);
  }
}
