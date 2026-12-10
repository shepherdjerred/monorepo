package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.npcs.app.NpcInteractEvent;
import java.util.EnumSet;
import java.util.Set;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.inventory.EquipmentSlot;

/** Compass use never punches an NPC, opens a container, or leaves an item in a grave. */
final class StarterCompassListener implements Listener {
  /** Player storage is slots 0 through 35; armor and offhand come after. */
  private static final int STORAGE = 36;

  private static final Set<InventoryAction> DROPS =
      EnumSet.of(
          InventoryAction.DROP_ALL_CURSOR,
          InventoryAction.DROP_ONE_CURSOR,
          InventoryAction.DROP_ALL_SLOT,
          InventoryAction.DROP_ONE_SLOT);

  /** Clicks that only pick up, put down or swap between the cursor and one storage slot. */
  private static final Set<InventoryAction> WITHIN_STORAGE =
      EnumSet.of(
          InventoryAction.NOTHING,
          InventoryAction.PICKUP_ALL,
          InventoryAction.PICKUP_SOME,
          InventoryAction.PICKUP_HALF,
          InventoryAction.PICKUP_ONE,
          InventoryAction.PLACE_ALL,
          InventoryAction.PLACE_SOME,
          InventoryAction.PLACE_ONE,
          InventoryAction.SWAP_WITH_CURSOR,
          InventoryAction.HOTBAR_SWAP);

  private final StarterCompass compass;
  private final ArrivalDialog dialog;

  StarterCompassListener(StarterCompass compass, ArrivalDialog dialog) {
    this.compass = compass;
    this.dialog = dialog;
  }

  private void open(Player player) {
    if (compass.pending(player)) dialog.show(player);
    else compass.reconcile(player);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void use(PlayerInteractEvent event) {
    if (event.getHand() != EquipmentSlot.HAND
        || !compass.manages(event.getPlayer())
        || !StarterCompass.marked(event.getItem())
        || (!event.getAction().isLeftClick() && !event.getAction().isRightClick())) return;
    event.setCancelled(true);
    open(event.getPlayer());
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void entity(PlayerInteractEntityEvent event) {
    if (event.getHand() != EquipmentSlot.HAND
        || !compass.manages(event.getPlayer())
        || !StarterCompass.marked(event.getPlayer().getInventory().getItemInMainHand())) return;
    event.setCancelled(true);
    open(event.getPlayer());
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void npc(NpcInteractEvent event) {
    if (!compass.manages(event.player())) return;
    if (!StarterCompass.marked(event.player().getInventory().getItemInMainHand())) return;
    event.setCancelled(true);
    open(event.player());
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void punch(EntityDamageByEntityEvent event) {
    if (!(event.getDamager() instanceof Player player)
        || !compass.manages(player)
        || !StarterCompass.marked(player.getInventory().getItemInMainHand())) return;
    event.setCancelled(true);
    open(player);
  }

  @EventHandler
  void drop(PlayerDropItemEvent event) {
    if (!compass.manages(event.getPlayer())) return;
    var item = event.getItemDrop().getItemStack();
    if (!StarterCompass.marked(item)) return;
    event.setCancelled(true);
    compass.stow(event.getPlayer());
  }

  @EventHandler
  void swap(PlayerSwapHandItemsEvent event) {
    if (!compass.manages(event.getPlayer())) return;
    if (StarterCompass.marked(event.getMainHandItem())
        || StarterCompass.marked(event.getOffHandItem())) event.setCancelled(true);
  }

  /**
   * The compass may move anywhere in its owner's own inventory storage (hotbar and main slots), but
   * never into a container, bundle, crafting grid, armor or offhand slot, where a copy could escape
   * reconciliation. Dropping it, from a slot or off the cursor, puts it away.
   */
  @EventHandler
  void click(InventoryClickEvent event) {
    if (!(event.getWhoClicked() instanceof Player player)) return;
    if (!compass.manages(player)) return;
    var inventory = player.getInventory();
    var current = StarterCompass.marked(event.getCurrentItem());
    var cursor = StarterCompass.marked(event.getCursor());
    var hotbar =
        event.getClick() == ClickType.NUMBER_KEY
            && StarterCompass.marked(inventory.getItem(event.getHotbarButton()));
    var offhand =
        event.getClick() == ClickType.SWAP_OFFHAND
            && StarterCompass.marked(inventory.getItemInOffHand());
    if (!current && !cursor && !hotbar && !offhand) return;
    var action = event.getAction();
    if (DROPS.contains(action)) {
      event.setCancelled(true);
      compass.stow(player);
      return;
    }
    var ownStorage = inventory.equals(event.getClickedInventory()) && event.getSlot() < STORAGE;
    var ownScreen = event.getView().getTopInventory().getType() == InventoryType.CRAFTING;
    var allowed =
        ownStorage
            && !offhand
            && event.getClick() != ClickType.SWAP_OFFHAND
            && (WITHIN_STORAGE.contains(action)
                || (action == InventoryAction.MOVE_TO_OTHER_INVENTORY && ownScreen));
    if (!allowed) event.setCancelled(true);
  }

  @EventHandler
  void drag(InventoryDragEvent event) {
    if (!(event.getWhoClicked() instanceof Player player)) return;
    if (!compass.manages(player) || !StarterCompass.marked(event.getOldCursor())) return;
    var view = event.getView();
    if (!event.getRawSlots().stream()
        .allMatch(slot ->
            player.getInventory().equals(view.getInventory(slot))
                && view.convertSlot(slot) < STORAGE)) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void death(PlayerDeathEvent event) {
    if (!compass.manages(event.getEntity())) return;
    event.getDrops().removeIf(StarterCompass::marked);
    if (!event.getKeepInventory() && compass.carried(event.getEntity()))
      event
          .getItemsToKeep()
          .add(StarterCompass.item(event.getEntity(), compass.remaining(event.getEntity())));
  }

  @EventHandler
  void respawn(PlayerRespawnEvent event) {
    compass.afterRespawn(event.getPlayer());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void world(PlayerChangedWorldEvent event) {
    compass.afterRespawn(event.getPlayer());
  }

  @EventHandler
  void close(InventoryCloseEvent event) {
    if (event.getPlayer() instanceof Player player && compass.pending(player))
      compass.afterRespawn(player);
  }

  @EventHandler
  void quit(PlayerQuitEvent event) {
    compass.left(event.getPlayer());
  }
}
