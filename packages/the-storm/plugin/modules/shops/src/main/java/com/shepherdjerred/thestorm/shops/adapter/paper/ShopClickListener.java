package com.shepherdjerred.thestorm.shops.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.item.FieldGuideItems;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.shops.app.ChestShops;
import com.shepherdjerred.thestorm.shops.app.Customer;
import com.shepherdjerred.thestorm.shops.app.Holdings;
import com.shepherdjerred.thestorm.shops.app.ShopTexts;
import com.shepherdjerred.thestorm.shops.app.TradeOutcome;
import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;
import com.shepherdjerred.thestorm.shops.domain.config.ChestShopSettings;
import com.shepherdjerred.thestorm.shops.domain.shop.CreationProblem;
import com.shepherdjerred.thestorm.shops.domain.shop.ItemFingerprint;
import com.shepherdjerred.thestorm.shops.domain.shop.ShopOwner;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import com.shepherdjerred.thestorm.shops.domain.sign.ItemNames;
import com.shepherdjerred.thestorm.shops.domain.trade.Direction;
import com.shepherdjerred.thestorm.shops.domain.trade.TradeProblem;
import java.util.List;
import java.util.Optional;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.EquipmentSlot;

/**
 * Clicks on shop signs. Customers buy with one click and sell with the other; the owner sets a
 * {@code ?} shop's item by right-clicking with it, checks stock with a right-click, and breaks the
 * sign with a left-click. Shop signs never open the sign editor.
 */
final class ShopClickListener implements Listener {

  private final ChestShopSettings settings;
  private final ChestShops shops;
  private final ShopBlocks blocks;
  private final ItemTemplates templates;
  private final Replies replies;
  private final ProductAnalytics analytics;
  private final ShopAccess access;
  private final com.shepherdjerred.thestorm.core.world.SealedWorlds sealed;

  ShopClickListener(
      ChestShopSettings settings, ChestShops shops, PaperTools tools, ShopAccess access) {
    this.settings = settings;
    this.shops = shops;
    this.blocks = tools.blocks();
    this.templates = tools.templates();
    this.replies = tools.replies();
    this.analytics = tools.context().analytics();
    this.access = access;
    this.sealed =
        tools
            .context()
            .services()
            .require(com.shepherdjerred.thestorm.core.world.SealedWorlds.class);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onQuit(PlayerQuitEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    shops.forget(event.getPlayer().getUniqueId());
    access.forget(event.getPlayer().getUniqueId());
  }

  @EventHandler(priority = EventPriority.HIGH)
  public void onClick(PlayerInteractEvent event) {
    var click = click(event.getAction());
    var block = event.getClickedBlock();
    if (click.isEmpty() || block == null || event.getHand() != EquipmentSlot.HAND) {
      return;
    }
    if (settings.shopsDisabledIn(block.getWorld().getName())) {
      disabled(event, click.orElseThrow(), block);
      return;
    }
    if (!blocks.registry().isReady()) {
      loading(event, blocks, block);
      return;
    }
    var shop = blocks.shopAtSign(block);
    if (shop.isEmpty()) {
      pending(event, block);
      return;
    }
    var player = event.getPlayer();
    if (!ordinaryPlayer(player)) {
      event.setCancelled(true);
      return;
    }
    var found = shop.orElseThrow();
    var tradingOwn =
        access.enabled(player.getUniqueId()) && found.owner().isOwnedBy(player.getUniqueId());
    if (manages(player, found) && (found.item().isEmpty() || !tradingOwn)) {
      if (click.orElseThrow() == ChestShopSettings.Click.RIGHT) {
        event.setCancelled(true);
        ownerClick(player, block, found);
      }
      return;
    }
    if (click.orElseThrow() == ChestShopSettings.Click.LEFT
        && player.isSneaking()
        && player.hasPermission(ShopsPermissions.ADMIN)) {
      return;
    }
    event.setCancelled(true);
    trade(player, found, settings.directionOf(click.orElseThrow()), tradingOwn);
  }

  /** A shop sign here is only decoration: a left click still breaks it like any other block. */
  private void disabled(PlayerInteractEvent event, ChestShopSettings.Click click, Block block) {
    if (click == ChestShopSettings.Click.LEFT || !blocks.isPendingShopSign(block)) return;
    event.setCancelled(true);
    event.getPlayer().sendMessage(Replies.error(ShopsCopy.errorWorldDisabled()));
  }

  private void pending(PlayerInteractEvent event, Block block) {
    if (!blocks.isPendingShopSign(block)) return;
    event.setCancelled(true);
    event.getPlayer().sendMessage(Replies.info(ShopsCopy.clickPendingShop()));
  }

  static void loading(PlayerInteractEvent event, ShopBlocks blocks, Block block) {
    if (blocks.isPendingShopSign(block)) {
      event.setCancelled(true);
      event.getPlayer().sendMessage(Replies.info(ShopsCopy.clickLoading()));
    }
  }

  /**
   * The owner of a chest shop; for an admin shop, any admin until its item is set (after that,
   * admins trade there like everyone else).
   */
  private static boolean manages(Player player, SignShop shop) {
    return shop.owner().isOwnedBy(player.getUniqueId())
        || (shop.isAdmin()
            && shop.item().isEmpty()
            && player.hasPermission(ShopsPermissions.ADMIN));
  }

  private void ownerClick(Player player, Block block, SignShop shop) {
    if (shop.item().isEmpty()) {
      var hand = player.getInventory().getItemInMainHand();
      if (hand.getType().isAir()) {
        player.sendMessage(Replies.info(ShopsCopy.clickHoldItemPrompt()));
        return;
      }
      if (FieldGuideItems.isGuide(hand)) {
        player.sendMessage(Replies.error(ShopsCopy.clickFieldGuide()));
        return;
      }
      if (ItemTemplates.containsPersonalItem(hand)) {
        player.sendMessage(Replies.error(ShopsCopy.clickCannotSellItem()));
        return;
      }
      if (shop.isAdmin() && ItemTemplates.holdsItems(hand)) {
        player.sendMessage(Replies.error(new CreationProblem.HoldsItems().describe()));
        return;
      }
      switch (shops.setItem(shop, templates.fingerprint(hand))) {
        case Result.Ok<SignShop, CreationProblem>(var updated) -> {
          blocks.rewrite(block, updated, updated.lines(settings.adminShopLabel()));
          player.sendMessage(
              Replies.success(ShopsCopy.clickItemSet(name(updated.item().orElseThrow()))));
        }
        case Result.Err<SignShop, CreationProblem>(var problem) ->
            player.sendMessage(Replies.error(problem.describe()));
      }
      return;
    }
    var item = shop.item().orElseThrow();
    var stock = containerHoldings(shop, item).stockpile();
    player.sendMessage(
        Replies.info(ShopsCopy.clickStockStatus(stock.count(), name(item), stock.space())));
  }

  private boolean ordinaryPlayer(Player player) {
    return player.getGameMode() == org.bukkit.GameMode.SURVIVAL
        && !sealed.isSealed(player.getWorld())
        && !sealed.sessions().occupied(player.getUniqueId());
  }

  private boolean tradable(Player player, String action, ItemFingerprint item) {
    return ShopMaterialAccess.may(player, action, item.material())
        && (item.bundleDeal() || !ItemTemplates.containsPersonalItem(templates.template(item)));
  }

  private void trade(Player player, SignShop shop, Direction direction, boolean tradingOwnStock) {
    if (shop.item().isEmpty()) {
      player.sendMessage(
          Replies.error(replies.texts().problem(new TradeProblem.ItemNotSet(), "items")));
      return;
    }
    var item = shop.item().orElseThrow();
    var action = direction == Direction.BUY ? "buy" : "sell";
    if (!tradable(player, action, item)) {
      player.sendMessage(
          Replies.error(
              direction == Direction.BUY
                  ? ShopsCopy.clickCannotBuyItem()
                  : ShopsCopy.clickCannotSellItem()));
      return;
    }
    if (item.bundleDeal()
        && templates.bundleItems(item).stream()
            .anyMatch(part ->
                ItemTemplates.containsPersonalItem(part)
                    || !ShopMaterialAccess.may(
                        player, action, ItemTemplates.key(part.getType())))) {
      player.sendMessage(Replies.error(ShopsCopy.clickCannotTradeBundleItem()));
      return;
    }
    var visit =
        new ChestShops.Visit(
            shop,
            direction,
            new Customer(player.getUniqueId(), player.getName()),
            new CustomerHoldings(
                new CustomerHoldings.Visit(player, sealed), playerHoldings(player, item)),
            shop.unlimitedStock() ? Holdings.UNLIMITED : containerHoldings(shop, item),
            shop.container()
                .flatMap(blocks::block)
                .map(ShopBlocks::containerBlocks)
                .orElseGet(List::of),
            player.hasPermission(ShopsPermissions.SKIP_TAX),
            tradingOwnStock);
    var goods = ShopTexts.goods(shop.quantity(), item.material());
    replies.whenDone(
        shops.trade(visit),
        player.getUniqueId(),
        outcome -> {
          replies.outcome(
              player,
              outcome,
              name(item),
              paid -> replies.texts().completed(direction, goods, paid, shopName(shop)));
          if (outcome instanceof TradeOutcome.Completed)
            analytics.interaction(
                player.getUniqueId(),
                direction == Direction.BUY
                    ? ProductAnalytics.Action.SHOP_BOUGHT
                    : ProductAnalytics.Action.SHOP_SOLD);
        });
  }

  private Holdings containerHoldings(SignShop shop, ItemFingerprint item) {
    var container = shop.container().orElseThrow();
    if (item.bundleDeal()) {
      return new BundleHoldings(
          () -> blocks.block(container).flatMap(ShopBlocks::inventoryOf),
          templates.bundleItems(item),
          () -> blocks.center(container));
    }
    return InventoryHoldings.of(
        () -> blocks.block(container).flatMap(ShopBlocks::inventoryOf),
        templates.template(item),
        () -> blocks.center(container));
  }

  private Holdings playerHoldings(Player player, ItemFingerprint item) {
    var server = player.getServer();
    var id = player.getUniqueId();
    var at = ShopBlocks.locationOf(player);
    if (item.bundleDeal()) {
      return new BundleHoldings(
          () -> Optional.ofNullable(server.getPlayer(id)).map(Player::getInventory),
          templates.bundleItems(item),
          () ->
              Optional.ofNullable(server.getPlayer(id))
                  .map(ShopBlocks::locationOf)
                  .or(() -> Optional.of(at)));
    }
    return InventoryHoldings.ofPlayer(server, id, templates.template(item), at);
  }

  private String shopName(SignShop shop) {
    return switch (shop.owner()) {
      case ShopOwner.Player(_, var name) -> ShopsCopy.clickOwnerShopName(name);
      case ShopOwner.Town(_, var name) -> ShopsCopy.clickOwnerShopName(name);
      case ShopOwner.Admin(var finite) ->
          finite
              ? ShopsCopy.clickHistoricShopName()
              : ShopsCopy.clickAdminShopName(settings.adminShopLabel());
    };
  }

  private static String name(ItemFingerprint item) {
    return ItemNames.pretty(item.material()) + (item.special() ? ItemNames.SPECIAL_MARK : "");
  }

  private static Optional<ChestShopSettings.Click> click(Action action) {
    return switch (action) {
      case LEFT_CLICK_BLOCK -> Optional.of(ChestShopSettings.Click.LEFT);
      case RIGHT_CLICK_BLOCK -> Optional.of(ChestShopSettings.Click.RIGHT);
      case LEFT_CLICK_AIR, RIGHT_CLICK_AIR, PHYSICAL -> Optional.empty();
    };
  }
}
