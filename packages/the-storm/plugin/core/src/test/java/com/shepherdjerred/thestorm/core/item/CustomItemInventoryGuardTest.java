package com.shepherdjerred.thestorm.core.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.Objects;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCreativeEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.inventory.PrepareItemCraftEvent;
import org.bukkit.inventory.CraftingInventory;
import org.bukkit.inventory.InventoryView;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class CustomItemInventoryGuardTest {
  private final ServerMock server = MockBukkit.mock();
  private final CustomItemInventoryGuard guard = new CustomItemInventoryGuard();

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private static ItemStack tagged(String key) {
    var paper = ItemStack.of(Material.PAPER);
    paper.editPersistentDataContainer(
        data -> data.set(new NamespacedKey("thestorm", key), PersistentDataType.STRING, "example"));
    return paper;
  }

  private InventoryView open(InventoryType type) {
    var player = server.addPlayer();
    return Objects.requireNonNull(player.openInventory(server.createInventory(player, type)));
  }

  @Test
  void anvilMustKeepThePrimaryTierAndCannotConsumeAnotherStormItem() {
    var top = org.mockito.Mockito.mock(org.bukkit.inventory.Inventory.class);
    org.mockito.Mockito.when(top.getType()).thenReturn(InventoryType.ANVIL);
    org.mockito.Mockito.when(top.getSize()).thenReturn(3);
    var gear = ItemStack.of(Material.DIAMOND_SWORD);
    gear.editPersistentDataContainer(data ->
        data.set(new NamespacedKey("thestorm", "storm_tier"), PersistentDataType.INTEGER, 2));
    org.mockito.Mockito.when(top.getItem(0)).thenReturn(gear);
    assertThat(CustomItemInventoryGuard.losesIdentity(top, gear.clone())).isFalse();
    assertThat(CustomItemInventoryGuard.losesIdentity(top, ItemStack.of(Material.DIAMOND_SWORD)))
        .isTrue();
    org.mockito.Mockito.when(top.getItem(1)).thenReturn(gear.clone());
    assertThat(CustomItemInventoryGuard.losesIdentity(top, gear.clone())).isTrue();
  }

  @Test
  void resultRechecksAutoFilledInputsAndLeavesTheIngredientsAlone() {
    var view = open(InventoryType.WORKBENCH);
    var grid = (CraftingInventory) view.getTopInventory();
    var token = tagged("seasonal_item");
    grid.setMatrix(new ItemStack[] {token});
    grid.setResult(ItemStack.of(Material.BOOK));
    guard.prepare(new PrepareItemCraftEvent(grid, view, false));
    assertThat(grid.getResult()).isNull();
    assertThat(Objects.requireNonNull(grid.getMatrix())[0]).isEqualTo(token);
    var take =
        new InventoryClickEvent(
            view,
            InventoryType.SlotType.RESULT,
            0,
            ClickType.SHIFT_LEFT,
            InventoryAction.MOVE_TO_OTHER_INVENTORY);
    guard.click(take);
    assertThat(take.isCancelled()).isTrue();
    grid.setMatrix(new ItemStack[] {ItemStack.of(Material.PAPER)});
    grid.setResult(ItemStack.of(Material.BOOK));
    guard.prepare(new PrepareItemCraftEvent(grid, view, false));
    assertThat(grid.getResult()).isEqualTo(ItemStack.of(Material.BOOK));
  }

  @Test
  void buttonShiftAndDragCannotFeedMachinesButStorageWorks() {
    for (var type : new InventoryType[] {InventoryType.DISPENSER, InventoryType.CHEST}) {
      var view = open(type);
      var token = tagged("spell");
      view.getPlayer().getInventory().setItem(0, token);
      var button =
          new InventoryClickEvent(
              view,
              InventoryType.SlotType.CONTAINER,
              0,
              ClickType.NUMBER_KEY,
              InventoryAction.HOTBAR_SWAP,
              0);
      var raw = view.getTopInventory().getSize();
      view.setItem(raw, token);
      var shift =
          new InventoryClickEvent(
              view,
              InventoryType.SlotType.CONTAINER,
              raw,
              ClickType.SHIFT_LEFT,
              InventoryAction.MOVE_TO_OTHER_INVENTORY);
      var drag = new InventoryDragEvent(view, null, token, false, Map.of(0, token));
      guard.click(button);
      guard.click(shift);
      guard.drag(drag);
      var machine = type == InventoryType.DISPENSER;
      assertThat(button.isCancelled()).isEqualTo(machine);
      assertThat(shift.isCancelled()).isEqualTo(machine);
      assertThat(drag.isCancelled()).isEqualTo(machine);
    }
  }

  @Test
  void automationRejectsPersonalItemsAndMachineInputs() {
    var from = server.createInventory(null, InventoryType.HOPPER);
    var storage = server.createInventory(null, InventoryType.CHEST);
    var machine = server.createInventory(null, InventoryType.FURNACE);
    var store = new InventoryMoveItemEvent(from, tagged("spell"), storage, true);
    var steal = new InventoryMoveItemEvent(from, tagged("spell_owner"), storage, true);
    var burn = new InventoryMoveItemEvent(from, tagged("spell"), machine, true);
    guard.move(store);
    guard.move(steal);
    guard.move(burn);
    assertThat(store.isCancelled()).isFalse();
    assertThat(steal.isCancelled()).isTrue();
    assertThat(burn.isCancelled()).isTrue();
  }

  @Test
  void directTransferChecksStorageRulesAndReturnsTheExactRemainder() {
    assertThat(
            CustomItems.canInsert(
                InventoryType.SHULKER_BOX, ItemStack.of(Material.BLUE_SHULKER_BOX)))
        .isFalse();
    assertThat(CustomItems.canInsert(InventoryType.SHULKER_BOX, ItemStack.of(Material.SHULKER_BOX)))
        .isFalse();
    assertThat(CustomItems.canInsert(InventoryType.FURNACE, ItemStack.of(Material.COBBLESTONE)))
        .isFalse();
    assertThat(CustomItems.canInsert(InventoryType.CHEST, tagged("spell_owner"))).isFalse();
    assertThat(CustomItems.canInsert(InventoryType.DROPPER, tagged("shard"))).isFalse();
    assertThat(CustomItems.canInsert(InventoryType.CHEST, tagged("shard"))).isTrue();

    var inv = server.createInventory(null, InventoryType.HOPPER);
    for (int slot = 1; slot < inv.getSize(); slot++)
      inv.setItem(slot, ItemStack.of(Material.DIRT, 64));
    inv.setItem(0, ItemStack.of(Material.STONE, 62));
    var input = ItemStack.of(Material.STONE, 7);
    assertThat(CustomItems.insert(inv, input)).isEqualTo(5);
    assertThat(inv.getItem(0)).isEqualTo(ItemStack.of(Material.STONE, 64));
    assertThat(input.getAmount()).isEqualTo(7);
    assertThat(CustomItems.insert(inv, input)).isEqualTo(7);
  }

  @Test
  void creativeCannotSupplyACustomStackOrCloneAnExistingOne() {
    var view = open(InventoryType.CHEST);
    var slot = InventoryType.SlotType.CONTAINER;
    var forge = new InventoryCreativeEvent(view, slot, 0, tagged("spell"));
    guard.click(forge);
    assertThat(forge.isCancelled()).isTrue();
    view.setItem(0, tagged("shard"));
    var clone =
        new InventoryClickEvent(view, slot, 0, ClickType.MIDDLE, InventoryAction.CLONE_STACK);
    guard.click(clone);
    assertThat(clone.isCancelled()).isTrue();
  }
}
