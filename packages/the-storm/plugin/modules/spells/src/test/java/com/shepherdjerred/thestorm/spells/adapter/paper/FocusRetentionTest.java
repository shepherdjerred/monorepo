package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.mockbukkit.mockbukkit.MockBukkit;

final class FocusRetentionTest {
  private final org.mockbukkit.mockbukkit.ServerMock server = MockBukkit.mock();
  private final SealedWorlds sealed = new SealedWorlds();
  private final FocusRetention guard = new FocusRetention(sealed);

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @ParameterizedTest
  @EnumSource(
      value = InventoryType.class,
      names = {"CHEST", "ENDER_CHEST", "SHULKER_BOX"})
  void storageRefusesDepositsAndAllowsRetrieval(InventoryType type) {
    var player = server.addPlayer();
    var view = Objects.requireNonNull(player.openInventory(server.createInventory(player, type)));
    var focus = focus();
    var bottom = view.getTopInventory().getSize();
    view.setItem(bottom, focus);
    view.setCursor(focus);
    player.getInventory().setItem(0, focus);
    player.getInventory().setItemInOffHand(focus);

    var place = click(view, 0, ClickType.LEFT, InventoryAction.PLACE_ALL);
    var shift = click(view, bottom, ClickType.SHIFT_LEFT, InventoryAction.MOVE_TO_OTHER_INVENTORY);
    var hotbar = click(view, 0, ClickType.NUMBER_KEY, InventoryAction.HOTBAR_SWAP);
    var offhand = click(view, 0, ClickType.SWAP_OFFHAND, InventoryAction.HOTBAR_SWAP);
    var drag = new InventoryDragEvent(view, ItemStack.empty(), focus, false, Map.of(0, focus));
    List.of(place, shift, hotbar, offhand).forEach(guard::click);
    guard.drag(drag);
    assertThat(List.of(place, shift, hotbar, offhand)).allMatch(InventoryClickEvent::isCancelled);
    assertThat(drag.isCancelled()).isTrue();

    view.setItem(0, focus);
    view.setCursor(ItemStack.empty());
    var retrieve = click(view, 0, ClickType.LEFT, InventoryAction.PICKUP_ALL);
    var shiftRetrieve =
        click(view, 0, ClickType.SHIFT_LEFT, InventoryAction.MOVE_TO_OTHER_INVENTORY);
    view.setCursor(focus);
    var rearrange = click(view, bottom + 1, ClickType.LEFT, InventoryAction.PLACE_ALL);
    List.of(retrieve, shiftRetrieve, rearrange).forEach(guard::click);
    assertThat(List.of(retrieve, shiftRetrieve, rearrange))
        .noneMatch(InventoryClickEvent::isCancelled);
  }

  @Test
  void onlyFociStayInTheInventoryOnDropAndDeath() {
    var player = server.addPlayer();
    var focus = focus();
    var scroll = paper("spell_form", "scroll");
    var book = paper("spell_form", "book");
    var point = player.getEyeLocation();
    var manual = new PlayerDropItemEvent(player, player.getWorld().dropItem(point, focus));
    var ordinary = new PlayerDropItemEvent(player, player.getWorld().dropItem(point, scroll));
    guard.drop(manual);
    guard.drop(ordinary);
    assertThat(manual.isCancelled()).isTrue();
    assertThat(ordinary.isCancelled()).isFalse();
    var death =
        new PlayerDeathEvent(
            player,
            DamageSource.builder(DamageType.GENERIC).build(),
            new ArrayList<>(List.of(focus, scroll, book)),
            0,
            Component.empty(),
            false);
    guard.death(death);
    assertThat(death.getItemsToKeep()).containsExactly(focus);
    assertThat(death.getDrops()).containsExactly(scroll, book);
  }

  private static InventoryClickEvent click(
      org.bukkit.inventory.InventoryView view,
      int slot,
      ClickType gesture,
      InventoryAction action) {
    return new InventoryClickEvent(
        view, InventoryType.SlotType.CONTAINER, slot, gesture, action, 0);
  }

  private static ItemStack focus() {
    return paper("spell_owner", "example-owner");
  }

  private static ItemStack paper(String key, String value) {
    var paper = ItemStack.of(Material.PAPER);
    paper.editPersistentDataContainer(
        data -> data.set(new NamespacedKey("thestorm", key), PersistentDataType.STRING, value));
    return paper;
  }
}
