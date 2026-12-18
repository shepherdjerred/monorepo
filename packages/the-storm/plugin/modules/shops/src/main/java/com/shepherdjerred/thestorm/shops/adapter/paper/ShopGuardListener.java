package com.shepherdjerred.thestorm.shops.adapter.paper;

import com.shepherdjerred.thestorm.shops.app.ChestShops;
import com.shepherdjerred.thestorm.shops.app.ShopLocks;
import com.shepherdjerred.thestorm.shops.app.ShopRegistry;
import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;
import com.shepherdjerred.thestorm.shops.domain.shop.ShopOwner;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import io.papermc.paper.event.entity.ItemTransportingEntityValidateTargetEvent;
import io.papermc.paper.event.player.PlayerOpenSignEvent;
import java.util.List;
import java.util.Optional;
import org.bukkit.block.Block;
import org.bukkit.block.data.type.Chest;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;

/**
 * Keeps shop stock where it belongs. A shop's container opens for its owner, an admin, or someone
 * allowed to access that name. The sign and container break for the owner, an admin, or someone
 * allowed to destroy that name. No machine or mob (hopper, hopper minecart, dropper, crafter,
 * copper golem) ever moves items into or out of it, even on the owner's own land; nothing opens
 * while a trade is settling; and explosions, pistons, fire and mobs leave shops alone.
 */
final class ShopGuardListener implements Listener {

  private final ShopRegistry registry;
  private final ShopLocks locks;
  private final ShopBlocks blocks;
  private final ChestShops shops;

  ShopGuardListener(ShopLocks locks, ShopBlocks blocks, ChestShops shops) {
    this.registry = blocks.registry();
    this.locks = locks;
    this.blocks = blocks;
    this.shops = shops;
  }

  /**
   * Right-clicking a shop container: the usual way to open it. Blocks may still be placed against
   * it; only opening is refused.
   */
  @EventHandler(priority = EventPriority.HIGH)
  public void onContainerClick(PlayerInteractEvent event) {
    var block = event.getClickedBlock();
    if (event.getAction() != Action.RIGHT_CLICK_BLOCK
        || block == null
        || event.useInteractedBlock() == Event.Result.DENY) {
      return;
    }
    var shopsHere = blocks.shopsOnContainer(block);
    if (shopsHere.isEmpty()) {
      return;
    }
    refusal(event.getPlayer(), shopsHere, true, false)
        .ifPresent(reason -> {
          event.setUseInteractedBlock(Event.Result.DENY);
          if (event.getHand() == EquipmentSlot.HAND) {
            event.getPlayer().sendMessage(Replies.error(reason));
          }
        });
  }

  /** Any other way a shop container's inventory opens. */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onOpen(InventoryOpenEvent event) {
    var shopsHere = blocks.shopsOwning(event.getInventory());
    if (shopsHere.isEmpty() || !(event.getPlayer() instanceof Player player)) {
      return;
    }
    refusal(player, shopsHere, true, false)
        .ifPresent(reason -> {
          event.setCancelled(true);
          player.sendMessage(Replies.error(reason));
        });
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onBreak(BlockBreakEvent event) {
    var block = event.getBlock();
    var shopsHere = blocks.shopsAt(block);
    if (shopsHere.isEmpty()) {
      return;
    }
    var player = event.getPlayer();
    var refusal = refusal(player, shopsHere, false, true);
    if (refusal.isPresent()) {
      event.setCancelled(true);
      player.sendMessage(Replies.error(refusal.orElseThrow()));
    }
  }

  /** A later protection listener may still cancel the break after our authorization check. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onBreakFinal(BlockBreakEvent event) {
    var shopsHere = blocks.shopsAt(event.getBlock());
    if (shopsHere.isEmpty() || !mayBreak(event.getPlayer(), shopsHere)) {
      return;
    }
    shopsHere.forEach(shops::remove);
    event
        .getPlayer()
        .sendMessage(
            Replies.info(
                shopsHere.size() == 1
                    ? ShopsCopy.guardShopRemoved()
                    : ShopsCopy.guardShopsRemoved()));
  }

  /** No one else may join a chest onto a shop chest: the double chest would open for them. */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onPlace(BlockPlaceEvent event) {
    var placed = event.getBlockPlaced();
    if (!(placed.getBlockData() instanceof Chest)) {
      return;
    }
    var player = event.getPlayer();
    var neighbors = blocks.shopsOnContainer(placed);
    if (!neighbors.isEmpty() && !mayOpen(player, neighbors)) {
      event.setCancelled(true);
      player.sendMessage(Replies.error(ShopsCopy.guardDoubleChestBlocked(owners(neighbors))));
    }
  }

  /**
   * Hoppers, hopper minecarts, droppers and crafters never move items into or out of a shop
   * container, whoever owns the land or the machine: shop stock moves only through trades and its
   * owner's hands.
   */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onMachineMove(InventoryMoveItemEvent event) {
    if (!blocks.shopsOwning(event.getSource()).isEmpty()
        || !blocks.shopsOwning(event.getDestination()).isEmpty()) {
      event.setCancelled(true);
    }
  }

  /** Copper golems never take items from, or bring items to, a shop container. */
  @EventHandler(priority = EventPriority.HIGH)
  public void onGolemTarget(ItemTransportingEntityValidateTargetEvent event) {
    if (!blocks.shopsOnContainer(event.getBlock()).isEmpty()) {
      event.setAllowed(false);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onEntityExplode(EntityExplodeEvent event) {
    event.blockList().removeIf(this::isShopBlock);
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onBlockExplode(BlockExplodeEvent event) {
    event.blockList().removeIf(this::isShopBlock);
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onPistonExtend(BlockPistonExtendEvent event) {
    if (event.getBlocks().stream().anyMatch(this::isShopBlock)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onPistonRetract(BlockPistonRetractEvent event) {
    if (event.getBlocks().stream().anyMatch(this::isShopBlock)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onEntityChangeBlock(EntityChangeBlockEvent event) {
    if (isShopBlock(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onBurn(BlockBurnEvent event) {
    if (isShopBlock(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  /** Shop signs are rewritten only by the plugin, never in the sign editor. */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onOpenSign(PlayerOpenSignEvent event) {
    if (registry.atSign(ShopBlocks.pos(event.getSign().getBlock())).isPresent()) {
      event.setCancelled(true);
    }
  }

  private boolean isShopBlock(Block block) {
    return !blocks.shopsAt(block).isEmpty();
  }

  /** A trade locks every block of its container, so one of these shops' containers is enough. */
  private boolean isBusy(List<SignShop> shopsHere) {
    return shopsHere.stream().flatMap(shop -> shop.container().stream()).anyMatch(locks::isBusy);
  }

  /** Why {@code player} may not open or break these shops right now, if they may not. */
  private Optional<String> refusal(
      Player player, List<SignShop> shopsHere, boolean container, boolean breaking) {
    if (isBusy(shopsHere)) {
      return Optional.of(ShopsCopy.guardTradeInProgress());
    }
    var allowed = breaking ? mayBreak(player, shopsHere) : mayOpen(player, shopsHere);
    if (allowed) {
      return Optional.empty();
    }
    var owners = owners(shopsHere);
    return Optional.of(
        container
            ? ShopsCopy.guardContainerBelongsTo(owners)
            : ShopsCopy.guardShopBelongsTo(owners));
  }

  /** Admins, the owner, or someone granted access to that name. */
  private static boolean mayOpen(Player player, List<SignShop> shopsHere) {
    return shopsHere.stream().allMatch(shop -> mayOpen(player, shop));
  }

  private static boolean mayOpen(Player player, SignShop shop) {
    if (player.hasPermission(ShopsPermissions.ADMIN)
        || shop.owner().isOwnedBy(player.getUniqueId())) {
      return true;
    }
    return shop.owner()
        .otherName()
        .filter(name -> ShopNameAccess.may(player, "access", name))
        .isPresent();
  }

  /** Admins, the owner, or someone granted destroy for that name. */
  private static boolean mayBreak(Player player, List<SignShop> shopsHere) {
    return shopsHere.stream().allMatch(shop -> mayBreak(player, shop));
  }

  private static boolean mayBreak(Player player, SignShop shop) {
    if (player.hasPermission(ShopsPermissions.ADMIN)
        || shop.owner().isOwnedBy(player.getUniqueId())) {
      return true;
    }
    return shop.owner()
        .otherName()
        .filter(name -> ShopNameAccess.may(player, "destroy", name))
        .isPresent();
  }

  private static String owners(List<SignShop> shopsHere) {
    return shopsHere.stream()
        .map(shop ->
            switch (shop.owner()) {
              case ShopOwner.Player(_, var name) -> name;
              case ShopOwner.Town(_, var name) -> name;
              case ShopOwner.Admin(_) -> ShopsCopy.guardOwnerServer();
            })
        .distinct()
        .reduce(ShopsCopy::guardOwnersJoin)
        .orElseThrow();
  }
}
