package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.ui.menu.MenuButton;
import com.shepherdjerred.thestorm.core.ui.menu.MenuPage;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.skygear.domain.GearConfig.Cost;
import com.shepherdjerred.thestorm.skygear.domain.GearConfig.Trade;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Sound;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * The Skywright's trades: every one is shown from the start, with what it costs and what the player
 * has. One click is one trade, paid straight from the inventory, so nothing sits in a window that
 * could close.
 */
final class TradeDesk {

  /** Trades in a row, with a free slot on both sides. */
  private static final int ACROSS = MenuPage.WIDTH - 2;

  private final GearRuntime runtime;
  private final GearItems items;
  private final Travellers travellers;
  private final Menus menus;
  private final Barter barter;

  TradeDesk(GearRuntime runtime, GearItems items, Travellers travellers, Menus menus) {
    this.runtime = runtime;
    this.items = items;
    this.travellers = travellers;
    this.menus = menus;
    this.barter = new Barter(items);
  }

  /** {@code player} talks to the Skywright. */
  void open(Player player) {
    if (!runtime.works(player)) {
      runtime.refuse(player, SkygearCopy.refusedHere());
      return;
    }
    gift(player);
    show(player);
  }

  private void gift(Player player) {
    var id = player.getUniqueId();
    if (!travellers.loaded() || travellers.gifted(id)) {
      return;
    }
    if (player.getInventory().firstEmpty() < 0) {
      GearRuntime.tell(player, SkygearCopy.tradeGiftNoRoom());
      return;
    }
    travellers.gave(id);
    player.getInventory().addItem(items.create(GearKind.WIND_CHARM, 1));
    GearRuntime.tell(player, SkygearCopy.tradeGift());
  }

  private void show(Player player) {
    var trades = runtime.config().goods().trades();
    var page =
        MenuPage.builder(
            Component.text(SkygearCopy.tradeTitle()), 2 + Math.ceilDiv(trades.size(), ACROSS));
    for (var index = 0; index < trades.size(); index++) {
      var trade = trades.get(index);
      var slot = (1 + index / ACROSS) * MenuPage.WIDTH + 1 + index % ACROSS;
      page.set(slot, MenuButton.of(icon(player, trade), (who, _) -> click(who, trade)));
    }
    menus.open(player, page.build());
  }

  private void click(Player player, Trade trade) {
    if (!runtime.works(player)) {
      return;
    }
    var problem = repairWait(player, trade);
    if (problem.isEmpty()) {
      problem =
          switch (barter.trade(player, trade)) {
            case DONE -> Optional.empty();
            case MISSING -> Optional.of(SkygearCopy.tradeMissing());
            case NO_ROOM -> Optional.of(SkygearCopy.tradeNoRoom());
          };
    }
    if (problem.isPresent()) {
      runtime.refuse(player, problem.orElseThrow());
      player.playSound(GearRuntime.at(player), Sound.ENTITY_VILLAGER_NO, 1, 1);
      return;
    }
    player.playSound(GearRuntime.at(player), Sound.ENTITY_VILLAGER_TRADE, 1, 1);
    show(player);
  }

  /** A spent charm is only repaired once it has recharged. */
  private Optional<String> repairWait(Player player, Trade trade) {
    var left = travellers.recharge(player.getUniqueId());
    var repairs =
        trade.costs().stream()
            .anyMatch(cost -> cost.gear().filter(GearKind.SPENT_WIND_CHARM::equals).isPresent());
    return repairs && left.isPositive()
        ? Optional.of(
            SkygearCopy.tradeCharmRecharging(left.plus(Duration.ofSeconds(59)).toMinutes()))
        : Optional.empty();
  }

  private ItemStack icon(Player player, Trade trade) {
    var icon = items.create(trade.gives(), trade.amount());
    var lines = new ArrayList<Component>();
    var lore = icon.lore();
    if (lore != null) {
      lines.addAll(lore);
    }
    lines.add(Component.empty());
    var ready = true;
    for (var cost : trade.costs()) {
      var have = barter.held(player.getInventory(), cost);
      ready &= have >= cost.count();
      lines.add(plain(price(cost, have), have >= cost.count()));
    }
    lines.add(Component.empty());
    var wait = repairWait(player, trade);
    var paid = ready;
    lines.add(
        plain(
            Component.text(
                wait.orElseGet(() -> paid ? SkygearCopy.tradeTake() : SkygearCopy.tradeMissing())),
            paid && wait.isEmpty()));
    icon.lore(List.copyOf(lines));
    return icon;
  }

  private Component price(Cost cost, int have) {
    var words = SkygearCopy.tradeCost(cost.count(), "\u0000", have).split("\u0000", -1);
    var name =
        cost.gear()
            .<Component>map(kind -> Component.text(items.plainName(kind)))
            .orElseGet(() -> Component.translatable(Barter.material(cost).translationKey()));
    return Component.text(words[0]).append(name).append(Component.text(words[1]));
  }

  private static Component plain(Component line, boolean good) {
    return line.color(good ? NamedTextColor.GREEN : NamedTextColor.RED)
        .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE);
  }
}
