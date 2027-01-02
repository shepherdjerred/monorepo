package com.shepherdjerred.thestorm.skygear.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.ui.menu.MenuHolder;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.skygear.adapter.paper.Barter.Outcome;
import com.shepherdjerred.thestorm.skygear.domain.GearConfig.Trade;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import java.time.Duration;
import java.util.List;
import java.util.Objects;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** The Skywright: exact goods, all or nothing, one free charm. */
final class TradesTest {

  private final Harness harness = new Harness();
  private final PlayerMock player = harness.player("Buyer");
  private final Barter barter = new Barter(harness.items);
  private final Travellers travellers = new Travellers(harness.runtime, harness.store);
  private final TradeDesk desk =
      new TradeDesk(
          harness.runtime, harness.items, travellers, new Menus(harness.plugin, harness.main));

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private Trade trade(GearKind gives) {
    return harness.config.goods().trades().stream()
        .filter(trade -> trade.gives() == gives)
        .findFirst()
        .orElseThrow();
  }

  private void give(GearKind kind, int amount) {
    player.getInventory().addItem(harness.items.create(kind, amount));
  }

  private int carried(GearKind kind) {
    return harness.count(player.getInventory(), kind);
  }

  @Test
  void anUpgradeTakesTheOldHookThePartAndTheMaterials() {
    give(GearKind.GRAPPLING_HOOK_1, 1);
    give(GearKind.ROOT_CLAW, 1);
    give(GearKind.SKYGLASS, 20);
    player.getInventory().addItem(ItemStack.of(Material.GOLD_INGOT, 8));

    assertThat(barter.trade(player, trade(GearKind.GRAPPLING_HOOK_2))).isEqualTo(Outcome.DONE);

    assertThat(carried(GearKind.GRAPPLING_HOOK_2)).isEqualTo(1);
    assertThat(carried(GearKind.GRAPPLING_HOOK_1)).isZero();
    assertThat(carried(GearKind.ROOT_CLAW)).isZero();
    assertThat(carried(GearKind.SKYGLASS)).isEqualTo(4);
    assertThat(player.getInventory().contains(Material.GOLD_INGOT)).isFalse();
  }

  @Test
  void onlyRealSkyglassPays() {
    player.getInventory().addItem(ItemStack.of(Material.PRISMARINE_CRYSTALS, 64));
    player.getInventory().addItem(ItemStack.of(GearItems.BASE, 64));
    player.getInventory().addItem(ItemStack.of(Material.FEATHER, 4));

    assertThat(barter.trade(player, trade(GearKind.WIND_CHARM))).isEqualTo(Outcome.MISSING);
    assertThat(player.getInventory().contains(Material.FEATHER, 4)).isTrue();
  }

  @Test
  void aNamedVanillaItemIsNotSpent() {
    var named = ItemStack.of(Material.FEATHER, 4);
    named.editMeta(meta -> meta.displayName(Component.text("Keepsake")));
    player.getInventory().addItem(named);
    give(GearKind.SKYGLASS, 12);

    assertThat(barter.trade(player, trade(GearKind.WIND_CHARM))).isEqualTo(Outcome.MISSING);
    assertThat(carried(GearKind.SKYGLASS)).isEqualTo(12);
  }

  @Test
  void aTradeThatDoesNotFitTakesNothing() {
    Harness.fill(player);
    player.getInventory().setItem(0, harness.items.create(GearKind.SKYGLASS, 64));
    player.getInventory().setItem(1, ItemStack.of(Material.FEATHER, 64));

    assertThat(barter.trade(player, trade(GearKind.WIND_CHARM))).isEqualTo(Outcome.NO_ROOM);

    assertThat(carried(GearKind.SKYGLASS)).isEqualTo(64);
    assertThat(player.getInventory().contains(Material.FEATHER, 64)).isTrue();
  }

  @Test
  void aTradeFitsIntoTheSlotItsPriceFrees() {
    Harness.fill(player);
    player.getInventory().setItem(0, harness.items.create(GearKind.SKYGLASS, 12));
    player.getInventory().setItem(1, ItemStack.of(Material.FEATHER, 64));

    assertThat(barter.trade(player, trade(GearKind.WIND_CHARM))).isEqualTo(Outcome.DONE);
    assertThat(carried(GearKind.WIND_CHARM)).isEqualTo(1);
  }

  /** The mock server ignores a stack size set on an item, so this is not the shipped sixteen. */
  private int fullStack() {
    return harness.items.create(GearKind.UPDRAFT_JAR, 1).getMaxStackSize();
  }

  /** A full inventory with more than the price of two jars, and jar stacks with this much room. */
  private void fullButForJars(int... room) {
    Harness.fill(player);
    var inventory = player.getInventory();
    inventory.setItem(0, harness.items.create(GearKind.BOTTLED_GUST, 2));
    inventory.setItem(1, harness.items.create(GearKind.SKYGLASS, 3));
    inventory.setItem(2, ItemStack.of(Material.GLASS_BOTTLE, 3));
    for (var index = 0; index < room.length; index++) {
      var jar = harness.items.create(GearKind.UPDRAFT_JAR, 1);
      inventory.setItem(3 + index, jar.asQuantity(fullStack() - room[index]));
    }
  }

  private int jarsIn(int slot) {
    var item = player.getInventory().getItem(slot);
    return harness.items.is(item, GearKind.UPDRAFT_JAR)
        ? Objects.requireNonNull(item).getAmount()
        : 0;
  }

  @Test
  void goodsAreSplitAcrossPartFullStacks() {
    fullButForJars(1, 1);

    assertThat(barter.trade(player, trade(GearKind.UPDRAFT_JAR))).isEqualTo(Outcome.DONE);

    assertThat(List.of(jarsIn(3), jarsIn(4))).containsExactly(fullStack(), fullStack());
    assertThat(carried(GearKind.BOTTLED_GUST)).isEqualTo(1);
    assertThat(carried(GearKind.SKYGLASS)).isEqualTo(1);
  }

  @Test
  void goodsThatAreOneShortOfFittingChangeNothing() {
    fullButForJars(1, 0);
    var before = java.util.Arrays.toString(player.getInventory().getStorageContents());

    assertThat(barter.trade(player, trade(GearKind.UPDRAFT_JAR))).isEqualTo(Outcome.NO_ROOM);

    assertThat(java.util.Arrays.toString(player.getInventory().getStorageContents()))
        .isEqualTo(before);
  }

  @Test
  void whatIsLeftAfterAPartFullStackGoesIntoAFreeSlot() {
    fullButForJars(1);
    player.getInventory().setItem(9, null);

    assertThat(barter.trade(player, trade(GearKind.UPDRAFT_JAR))).isEqualTo(Outcome.DONE);

    assertThat(List.of(jarsIn(3), jarsIn(9))).containsExactly(fullStack(), 1);
  }

  @Test
  void theFirstCharmIsFreeOnceEver() {
    travellers.load(List.of());

    desk.open(player);
    desk.open(player);
    assertThat(carried(GearKind.WIND_CHARM)).isEqualTo(1);

    var afterRestart = new Travellers(harness.runtime, harness.store);
    afterRestart.load(List.copyOf(harness.store.travellers.values()));
    new TradeDesk(
            harness.runtime, harness.items, afterRestart, new Menus(harness.plugin, harness.main))
        .open(player);
    assertThat(carried(GearKind.WIND_CHARM)).isEqualTo(1);
  }

  @Test
  void aFullInventoryKeepsTheFreeCharmForLater() {
    travellers.load(List.of());
    Harness.fill(player);
    desk.open(player);
    assertThat(carried(GearKind.WIND_CHARM)).isZero();

    player.getInventory().setItem(3, null);
    desk.open(player);
    assertThat(carried(GearKind.WIND_CHARM)).isEqualTo(1);
  }

  @Test
  void everyTradeIsOnShowAndASpentCharmIsRepairedOnlyAfterItRecharged() {
    travellers.load(List.of());
    travellers.gave(player.getUniqueId());
    give(GearKind.SPENT_WIND_CHARM, 1);
    give(GearKind.SKYGLASS, 2);
    travellers.charmReadyAt(
        player.getUniqueId(), harness.clock.instant().plus(Duration.ofMinutes(10)));
    desk.open(player);
    var window = player.getOpenInventory().getTopInventory();
    assertThat(window.getHolder()).isInstanceOf(MenuHolder.class);
    assertThat(java.util.Arrays.stream(window.getContents()).filter(Objects::nonNull))
        .hasSize(harness.config.goods().trades().size());

    clickRepair();
    assertThat(carried(GearKind.WIND_CHARM)).isZero();

    harness.clock.advance(Duration.ofMinutes(10));
    clickRepair();
    assertThat(carried(GearKind.WIND_CHARM)).isEqualTo(1);
    assertThat(carried(GearKind.SPENT_WIND_CHARM)).isZero();
    assertThat(carried(GearKind.SKYGLASS)).isZero();
  }

  /** The second trade on show. */
  private void clickRepair() {
    harness
        .server
        .getPluginManager()
        .callEvent(
            new InventoryClickEvent(
                player.getOpenInventory(),
                InventoryType.SlotType.CONTAINER,
                11,
                ClickType.LEFT,
                InventoryAction.PICKUP_ALL));
    harness.main.settle();
  }
}
