package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.item.FieldGuideItems;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Crafter;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.event.block.CrafterCraftEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.inventory.PrepareItemCraftEvent;
import org.bukkit.inventory.CraftingInventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.ShapelessRecipe;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class FieldGuideGuardTest {
  private ServerMock server;
  private final FieldGuideGuard guard = new FieldGuideGuard();

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void onlyPersonalGuidesAreRemovedFromCraftResults(boolean personal) {
    var player = server.addPlayer();
    var inventory = (CraftingInventory) server.createInventory(player, InventoryType.WORKBENCH);
    var book = book(personal);
    var quill = ItemStack.of(Material.WRITABLE_BOOK);
    inventory.setMatrix(new ItemStack[] {book, quill});
    var result = ItemStack.of(Material.WRITTEN_BOOK);
    inventory.setResult(result);
    var view = Objects.requireNonNull(player.openInventory(inventory));

    guard.onPrepareCraft(new PrepareItemCraftEvent(inventory, view, false));

    assertThat(inventory.getResult()).isEqualTo(personal ? null : result);
    var matrix = Objects.requireNonNull(inventory.getMatrix());
    assertThat(matrix[0]).isEqualTo(book);
    assertThat(matrix[1]).isEqualTo(quill);
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void automatedCraftingRejectsOnlyPersonalGuides(boolean personal) {
    var block = server.addSimpleWorld("world").getBlockAt(0, 64, 0);
    block.setType(Material.CRAFTER);
    var crafter = (Crafter) block.getState();
    crafter.getInventory().setItem(0, book(personal));
    var result = ItemStack.of(Material.WRITTEN_BOOK);
    var recipe =
        new ShapelessRecipe(new NamespacedKey("thestorm", "test_book"), result)
            .addIngredient(Material.WRITTEN_BOOK)
            .addIngredient(Material.WRITABLE_BOOK);
    var event = new CrafterCraftEvent(block, recipe, result);

    guard.onAutoCraft(event);

    assertThat(event.isCancelled()).isEqualTo(personal);
  }

  @Test
  void normalMovementWorksWhileHotbarSwapsToAnExternalInventoryAreRefused() {
    var player = server.addPlayer();
    var chest = server.createInventory(null, InventoryType.CHEST);
    var view = Objects.requireNonNull(player.openInventory(chest));
    var bottomSlot = chest.getSize();
    view.setItem(bottomSlot, book(true));
    player.getInventory().setItem(0, book(true));
    var allowed =
        new InventoryClickEvent(
            view,
            InventoryType.SlotType.CONTAINER,
            bottomSlot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    var external =
        new InventoryClickEvent(
            view,
            InventoryType.SlotType.CONTAINER,
            0,
            ClickType.NUMBER_KEY,
            InventoryAction.HOTBAR_SWAP,
            0);

    guard.onClick(allowed);
    guard.onClick(external);

    assertThat(FieldGuideItems.isGuide(allowed.getCurrentItem())).isTrue();
    assertThat(allowed.isCancelled()).isFalse();
    assertThat(external.isCancelled()).isTrue();
  }

  @Test
  void deathRetainsOnlyTheMarkedCopy() {
    var guide = book(true);
    var plain = book(false);
    var drops = new ArrayList<>(List.of(guide, plain));
    var event =
        new PlayerDeathEvent(
            server.addPlayer(),
            DamageSource.builder(DamageType.GENERIC).build(),
            drops,
            0,
            net.kyori.adventure.text.Component.empty(),
            false);

    guard.onDeath(event);

    assertThat(event.getItemsToKeep()).containsExactly(guide);
    assertThat(event.getDrops()).containsExactly(plain);
  }

  private static ItemStack book(boolean personal) {
    var item = ItemStack.of(Material.WRITTEN_BOOK);
    if (personal) FieldGuideItems.mark(item);
    return item;
  }
}
