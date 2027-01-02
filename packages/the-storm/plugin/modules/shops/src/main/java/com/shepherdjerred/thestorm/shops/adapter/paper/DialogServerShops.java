package com.shepherdjerred.thestorm.shops.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.shops.app.CatalogTrades;
import com.shepherdjerred.thestorm.shops.app.Customer;
import com.shepherdjerred.thestorm.shops.app.ServerShops;
import com.shepherdjerred.thestorm.shops.app.ShopCurrencies;
import com.shepherdjerred.thestorm.shops.app.ShopSpecialOffers;
import com.shepherdjerred.thestorm.shops.app.ShopTexts;
import com.shepherdjerred.thestorm.shops.app.TradeOutcome;
import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;
import com.shepherdjerred.thestorm.shops.domain.catalog.Catalog;
import com.shepherdjerred.thestorm.shops.domain.catalog.CatalogEntry;
import com.shepherdjerred.thestorm.shops.domain.sign.ItemNames;
import com.shepherdjerred.thestorm.shops.domain.trade.Direction;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.dialog.DialogResponseView;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.input.DialogInput;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.Set;
import java.util.function.Consumer;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * The NPC shops as Paper dialogs. A catalog opens as a list of buttons, one per item with its
 * prices; an item opens a second dialog with a quantity slider and Buy/Sell buttons. Every button
 * checks that the player is still within reach of where the shop was opened (the shopkeeper NPC),
 * so a dialog left open cannot be used from across the map.
 *
 * <p>Dialogs rather than a chest menu: a dialog cannot leak items the way a chest menu can (no
 * shift-clicks, drags or number keys to cancel), it can ask for a quantity, and Geyser turns it
 * into a native Bedrock form (buttons become a simple form; the slider and buttons a custom form).
 * The item icon is the one thing Bedrock drops, so every button and body also names the item in
 * text.
 */
final class DialogServerShops implements ServerShops {

  private static final ClickCallback.Options ONCE =
      ClickCallback.Options.builder().uses(1).lifetime(Duration.ofMinutes(10)).build();
  private static final String LOTS = "lots";
  private static final int BUTTON_WIDTH = 150;

  private final CatalogTrades trades;
  private final Replies replies;
  private final ShopSpecialOffers specialOffers;
  private final Scheduler scheduler;
  private final int maxDistance;
  private final ProductAnalytics analytics;
  private final com.shepherdjerred.thestorm.core.world.SealedWorlds sealed;

  record Controls(
      Scheduler scheduler,
      ProductAnalytics analytics,
      com.shepherdjerred.thestorm.core.world.SealedWorlds sealed,
      ShopSpecialOffers specialOffers) {}

  /**
   * @param maxDistance how far, in blocks, a player may be from where the shop was opened
   */
  DialogServerShops(CatalogTrades trades, Replies replies, Controls controls, int maxDistance) {
    this.trades = trades;
    this.replies = replies;
    this.specialOffers = controls.specialOffers();
    this.scheduler = controls.scheduler();
    this.sealed = controls.sealed();
    this.analytics = controls.analytics();
    this.maxDistance = maxDistance;
  }

  /**
   * A catalog opened at a place.
   *
   * @param catalog the catalog
   * @param at where it was opened: the shopkeeper, or the player for {@code /shop}
   */
  private record Visit(Catalog catalog, Location at, CustomerHoldings.Visit customer) {}

  @Override
  public void open(Player player, String catalogId) {
    open(player, catalogId, ShopBlocks.locationOf(player));
  }

  @Override
  public void open(Player player, String catalogId, Location shopkeeper) {
    var catalog =
        trades
            .catalog(catalogId)
            .orElseThrow(() -> new IllegalArgumentException("No shop catalog " + catalogId));
    if (!trades.open(catalog)) {
      player.sendMessage(
          Replies.error(ShopTexts.outOfSeason(catalog.name(), catalog.season().orElseThrow())));
      return;
    }
    var customer = new CustomerHoldings.Visit(player, sealed);
    if (!customer.valid(player)) return;
    player.showDialog(menu(new Visit(catalog, shopkeeper.clone(), customer)));
    analytics.interaction(player.getUniqueId(), ProductAnalytics.Action.SHOP_OPENED);
  }

  @Override
  public boolean has(String catalogId) {
    return trades.catalog(catalogId).isPresent();
  }

  @Override
  public Set<String> catalogIds() {
    return trades.ids();
  }

  @Override
  public Set<String> openSeasonalCatalogIds() {
    return trades.openSeasonalCatalogIds();
  }

  private Dialog menu(Visit visit) {
    var catalog = visit.catalog();
    var buttons =
        catalog.entries().stream()
            .map(entry ->
                ActionButton.builder(Component.text(entryLabel(entry)))
                    .tooltip(Component.text(texts(catalog).entryPrices(entry)))
                    .width(BUTTON_WIDTH)
                    .action(onClick(visit, player -> showEntry(player, visit, entry)))
                    .build())
            .toList();
    return Dialog.create(factory ->
        factory
            .empty()
            .base(
                DialogBase.builder(Component.text(catalog.name()))
                    .canCloseWithEscape(true)
                    .body(List.of(DialogBody.plainMessage(Component.text(catalog.greeting()))))
                    .build())
            .type(
                DialogType.multiAction(buttons)
                    .columns(2)
                    .exitAction(
                        ActionButton.builder(Component.text(ShopsCopy.dialogClose())).build())
                    .build()));
  }

  /** Looks up today's allowances, then shows the item's dialog. */
  private void showEntry(Player player, Visit visit, CatalogEntry entry) {
    var customer = customer(player);
    var buyLeft = trades.remainingToday(visit.catalog(), entry, Direction.BUY, customer);
    var sellLeft = trades.remainingToday(visit.catalog(), entry, Direction.SELL, customer);
    replies.whenDone(
        buyLeft.thenCombine(sellLeft, Allowances::new),
        player.getUniqueId(),
        allowances -> {
          if (player.isOnline()) {
            player.showDialog(entryDialog(visit, entry, allowances));
          }
        });
  }

  private record Allowances(OptionalInt buy, OptionalInt sell) {}

  private Dialog entryDialog(Visit visit, CatalogEntry entry, Allowances allowances) {
    var special =
        entry.specialOffer()
            ? Optional.of(specialOffer(entry))
            : Optional.<ShopSpecialOffers.Offer>empty();
    var name =
        special
            .map(ShopSpecialOffers.Offer::displayName)
            .orElseGet(() -> ItemNames.pretty(entry.itemKey()));
    var icon =
        special
            .map(offer -> offer.icon(entry.quantity()))
            .orElseGet(() -> {
              var material = material(entry);
              return ItemStack.of(material, Math.min(entry.quantity(), material.getMaxStackSize()));
            });
    var singleLot = special.map(ShopSpecialOffers.Offer::singleLot).orElse(false);
    var body = new ArrayList<DialogBody>();
    body.add(
        DialogBody.item(icon)
            .description(DialogBody.plainMessage(Component.text(entryLabel(entry))))
            .build());
    body.add(DialogBody.plainMessage(Component.text(details(visit.catalog(), entry, allowances))));
    var inputs = new ArrayList<DialogInput>();
    if (!singleLot && trades.maxLots() > 1) {
      inputs.add(
          DialogInput.numberRange(
                  LOTS,
                  Component.text(ShopsCopy.dialogLotsLabel(entry.quantity(), name)),
                  1,
                  trades.maxLots())
              .step(1f)
              .initial(1f)
              .build());
    }
    var buttons = new ArrayList<ActionButton>(2);
    entry
        .buy()
        .ifPresent(price -> buttons.add(tradeButton(visit, entry, Direction.BUY, singleLot)));
    entry
        .sell()
        .ifPresent(price -> buttons.add(tradeButton(visit, entry, Direction.SELL, singleLot)));
    return Dialog.create(factory ->
        factory
            .empty()
            .base(
                DialogBase.builder(
                        Component.text(ShopsCopy.dialogEntryTitle(visit.catalog().name(), name)))
                    .canCloseWithEscape(true)
                    .body(body)
                    .inputs(inputs)
                    .build())
            .type(
                DialogType.multiAction(buttons)
                    .columns(buttons.size())
                    .exitAction(
                        ActionButton.builder(Component.text(ShopsCopy.dialogBack()))
                            .action(onClick(visit, player -> player.showDialog(menu(visit))))
                            .build())
                    .build()));
  }

  private String details(Catalog catalog, CatalogEntry entry, Allowances allowances) {
    var lines = new ArrayList<String>();
    lines.add(ShopsCopy.dialogEntryDetails(texts(catalog).entryPrices(entry), entryLabel(entry)));
    if (entry.buy().isPresent()) {
      allowances.buy().ifPresent(left -> lines.add(ShopsCopy.dialogBuyRemaining(left)));
    }
    if (entry.sell().isPresent()) {
      allowances.sell().ifPresent(left -> lines.add(ShopsCopy.dialogSellRemaining(left)));
    }
    return String.join("\n", lines);
  }

  private ActionButton tradeButton(
      Visit visit, CatalogEntry entry, Direction direction, boolean singleLot) {
    var label =
        switch (direction) {
          case BUY -> ShopsCopy.dialogBuyButton();
          case SELL -> ShopsCopy.dialogSellButton();
        };
    var price = entry.prices().forDirection(direction).orElseThrow().crystals();
    return ActionButton.builder(Component.text(label))
        .tooltip(
            Component.text(
                ShopsCopy.dialogTradeTooltip(
                    label, entryLabel(entry), texts(visit.catalog()).words(price))))
        .action(
            DialogAction.customClick(
                (view, audience) ->
                    onPlayer(
                        audience,
                        visit,
                        player ->
                            trade(
                                player,
                                new Pick(visit, entry),
                                direction,
                                singleLot ? Optional.of(1) : lots(view))),
                ONCE))
        .build();
  }

  /** The slider's value, parsed once here: untrusted client input. */
  private Optional<Integer> lots(DialogResponseView view) {
    if (trades.maxLots() == 1) {
      return Optional.of(1);
    }
    var value = view.getFloat(LOTS);
    if (value == null || value.isNaN() || value < 1 || value > trades.maxLots()) {
      return Optional.empty();
    }
    return Optional.of(Math.round(value));
  }

  /**
   * One line of one catalog, opened at a place.
   *
   * @param visit the catalog and where it was opened
   * @param entry the line
   */
  private record Pick(Visit visit, CatalogEntry entry) {}

  private record TradeOrder(Direction direction, int lots) {}

  private record TradeLabel(String itemName, String goods) {}

  private record TradePlan(
      Pick pick,
      TradeOrder order,
      com.shepherdjerred.thestorm.shops.app.Holdings customerHoldings,
      TradeLabel label) {}

  private void trade(Player player, Pick pick, Direction direction, Optional<Integer> lots) {
    var entry = pick.entry();
    if (lots.isEmpty()) {
      player.sendMessage(Replies.error(ShopsCopy.dialogInvalidLots(trades.maxLots())));
      return;
    }
    if (entry.specialOffer()) {
      var offer = specialOffer(entry);
      if (offer.singleLot() && lots.orElseThrow() != 1) {
        player.sendMessage(Replies.error(ShopsCopy.dialogInvalidLots(1)));
        return;
      }
      replies.whenDone(
          offer.checkEligibility(player.getUniqueId()),
          player.getUniqueId(),
          refusal -> {
            if (!player.isOnline()) {
              return;
            }
            if (refusal.isPresent()) {
              player.sendMessage(Replies.error(refusal.orElseThrow()));
              return;
            }
            executeTrade(
                player,
                new TradePlan(
                    pick,
                    new TradeOrder(direction, lots.orElseThrow()),
                    offer.customerHoldings(player),
                    new TradeLabel(
                        offer.displayName(),
                        entryGoods(entry, lots.orElseThrow(), offer.displayName()))));
          });
      return;
    }
    var material = material(entry);
    executeTrade(
        player,
        new TradePlan(
            pick,
            new TradeOrder(direction, lots.orElseThrow()),
            InventoryHoldings.ofPlayer(
                player.getServer(),
                player.getUniqueId(),
                ItemStack.of(material),
                ShopBlocks.locationOf(player)),
            new TradeLabel(
                ItemNames.pretty(entry.itemKey()),
                ShopTexts.goods(entry.quantity() * lots.orElseThrow(), entry.itemKey()))));
  }

  private void executeTrade(Player player, TradePlan plan) {
    var pick = plan.pick();
    if (!near(player, pick.visit())) return;
    var catalog = pick.visit().catalog();
    var entry = pick.entry();
    var direction = plan.order().direction();
    var lots = plan.order().lots();
    var order =
        new CatalogTrades.Order(
            catalog,
            entry,
            direction,
            lots,
            customer(player),
            new CustomerHoldings(pick.visit().customer(), plan.customerHoldings()));
    replies.whenDone(
        trades.trade(order),
        player.getUniqueId(),
        outcome -> {
          var texts = texts(catalog);
          replies.outcome(
              player,
              texts,
              new Replies.Outcome(
                  outcome,
                  plan.label().itemName(),
                  paid -> texts.completed(direction, plan.label().goods(), paid, catalog.name())));
          if (outcome instanceof TradeOutcome.Completed(var receipt)) {
            analytics.interaction(
                player.getUniqueId(),
                direction == Direction.BUY
                    ? ProductAnalytics.Action.SHOP_BOUGHT
                    : ProductAnalytics.Action.SHOP_SOLD);
            if (catalog.season().isPresent() && direction == Direction.BUY) {
              analytics.game(
                  player.getUniqueId(),
                  ProductAnalytics.GameEvent.SEASONAL_SHOP_PURCHASED,
                  Map.of(
                      "event",
                      catalog.season().orElseThrow(),
                      "catalog",
                      catalog.id(),
                      "item",
                      entry.itemKey(),
                      "quantity",
                      entry.quantity() * lots,
                      "cost",
                      receipt.amount().amount(),
                      "currency",
                      ShopCurrencies.of(catalog.currency()).key()));
            }
          }
          if (player.isOnline() && near(player, pick.visit())) {
            showEntry(player, pick.visit(), entry);
          }
        });
  }

  private String entryLabel(CatalogEntry entry) {
    if (!entry.specialOffer()) {
      return ShopTexts.entryLabel(entry);
    }
    var name = specialOffer(entry).displayName();
    return entry.quantity() == 1 ? name : ShopsCopy.tradeGoods(entry.quantity(), name);
  }

  private static String entryGoods(CatalogEntry entry, int lots, String displayName) {
    var total = Math.multiplyExact(entry.quantity(), lots);
    return total == 1 ? displayName : ShopsCopy.tradeGoods(total, displayName);
  }

  private ShopSpecialOffers.Offer specialOffer(CatalogEntry entry) {
    return specialOffers
        .resolve(entry.itemKey())
        .orElseThrow(
            () -> new IllegalStateException("unresolved special shop offer: " + entry.itemKey()));
  }

  /** A button action that runs once, on the main thread, for the player who clicked. */
  private DialogAction onClick(Visit visit, Consumer<Player> action) {
    return DialogAction.customClick((view, audience) -> onPlayer(audience, visit, action), ONCE);
  }

  /** Runs {@code action} on the main thread if the player is still near the shop. */
  private void onPlayer(Audience audience, Visit visit, Consumer<Player> action) {
    if (!(audience instanceof Player player)) {
      return;
    }
    scheduler.runOnMainThread(() -> {
      if (near(player, visit)) {
        action.accept(player);
      } else {
        player.sendMessage(Replies.error(ShopsCopy.dialogTooFar(visit.catalog().name())));
      }
    });
  }

  private boolean near(Player player, Visit visit) {
    var at = ShopBlocks.locationOf(player);
    return visit.customer().valid(player)
        && Objects.equals(at.getWorld(), visit.at().getWorld())
        && at.distanceSquared(visit.at()) <= (double) maxDistance * maxDistance;
  }

  /** Shop texts with prices in {@code catalog}'s currency. */
  private ShopTexts texts(Catalog catalog) {
    return replies.texts().in(ShopCurrencies.of(catalog.currency()));
  }

  private static Customer customer(Player player) {
    return new Customer(player.getUniqueId(), player.getName());
  }

  private static Material material(CatalogEntry entry) {
    return ItemTemplates.item(entry.itemKey())
        .orElseThrow(
            () -> new IllegalStateException("validated item vanished: " + entry.itemKey()));
  }
}
