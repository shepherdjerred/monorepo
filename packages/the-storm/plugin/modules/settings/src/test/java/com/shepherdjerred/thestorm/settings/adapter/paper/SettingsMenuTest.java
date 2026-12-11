package com.shepherdjerred.thestorm.settings.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.settings.SettingsCatalogJson;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.core.ui.menu.MenuHolder;
import java.util.Objects;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class SettingsMenuTest {

  private final SettingsFixture fixture = new SettingsFixture();

  @AfterEach
  void tearDown() {
    fixture.close();
  }

  @Test
  void listsCategoriesThenShortcuts() {
    var player = fixture.server.addPlayer();
    fixture.menu.open(player);

    var top = player.getOpenInventory().getTopInventory();
    assertThat(top.getHolder()).isInstanceOf(MenuHolder.class);
    assertThat(name(top.getItem(0))).isEqualTo("Chat");
    assertThat(Objects.requireNonNull(top.getItem(0)).getType()).isEqualTo(Material.WRITABLE_BOOK);
    assertThat(name(top.getItem(1))).isEqualTo("Skills");
    assertThat(name(top.getItem(2))).isEqualTo("Titles");
    assertThat(top.getItem(3)).isNull();
  }

  @Test
  void clickingFlipsAValueAndRightClickingResetsIt() {
    var player = fixture.server.addPlayer();
    fixture.menu.open(player);
    click(player, 0, ClickType.LEFT);

    var top = player.getOpenInventory().getTopInventory();
    assertThat(name(top.getItem(0))).isEqualTo("Messages");
    assertThat(Objects.requireNonNull(top.getItem(0)).getType()).isEqualTo(Material.LIME_DYE);
    assertThat(Objects.requireNonNull(top.getItem(1)).getType()).isEqualTo(Material.BARRIER);
    assertThat(name(top.getItem(27))).isEqualTo("Back");
    assertThat(name(top.getItem(35))).isEqualTo("Reset Chat");

    click(player, 0, ClickType.LEFT);
    assertThat(fixture.values).containsEntry("chat.messages", SettingValue.of(false));
    assertThat(
            Objects.requireNonNull(player.getOpenInventory().getTopInventory().getItem(0))
                .getType())
        .isEqualTo(Material.GRAY_DYE);

    click(player, 0, ClickType.RIGHT);
    assertThat(fixture.values).containsEntry("chat.messages", SettingValue.of(true));

    click(player, 1, ClickType.LEFT);
    assertThat(fixture.values).doesNotContainKey("chat.link");

    click(player, 27, ClickType.LEFT);
    assertThat(name(player.getOpenInventory().getTopInventory().getItem(0))).isEqualTo("Chat");
  }

  @Test
  void movingItemsIntoAMenuIsCancelled() {
    var player = fixture.server.addPlayer();
    fixture.menu.open(player);
    var event = click(player, 40, ClickType.SHIFT_LEFT);
    assertThat(event.isCancelled()).isTrue();
  }

  @Test
  void queuedClickDoesNotReopenAClosedMenu() {
    var player = fixture.server.addPlayer();
    fixture.menu.open(player);
    fireClick(player, 0, ClickType.LEFT);
    player.closeInventory();
    var closed = player.getOpenInventory().getTopInventory();
    fixture.server.getScheduler().performOneTick();
    assertThat(player.getOpenInventory().getTopInventory()).isSameAs(closed);
  }

  @Test
  void savingDoesNotReopenAClosedMenu() {
    var player = fixture.server.addPlayer();
    fixture.menu.open(player);
    click(player, 0, ClickType.LEFT);

    fixture.persisted = new CompletableFuture<>();
    click(player, 0, ClickType.LEFT);
    player.closeInventory();
    var closed = player.getOpenInventory().getTopInventory();
    assertThat(fixture.persisted.complete(null)).isTrue();

    assertThat(fixture.values).containsEntry("chat.messages", SettingValue.of(false));
    assertThat(player.getOpenInventory().getTopInventory()).isSameAs(closed);
  }

  @Test
  void everyBundledIconIsAnItem() {
    var catalog = SettingsCatalogJson.bundled();
    catalog.categories().forEach(category -> SettingsMenu.material(category.icon()));
    catalog.shortcuts().forEach(shortcut -> SettingsMenu.material(shortcut.icon()));
    assertThatThrownBy(() -> SettingsMenu.material("minecraft:water"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  private InventoryClickEvent click(PlayerMock player, int slot, ClickType type) {
    var event = fireClick(player, slot, type);
    fixture.server.getScheduler().performOneTick();
    return event;
  }

  private InventoryClickEvent fireClick(PlayerMock player, int slot, ClickType type) {
    var event =
        new InventoryClickEvent(
            player.getOpenInventory(),
            slot < player.getOpenInventory().getTopInventory().getSize()
                ? InventoryType.SlotType.CONTAINER
                : InventoryType.SlotType.QUICKBAR,
            slot,
            type,
            InventoryAction.PICKUP_ALL);
    fixture.server.getPluginManager().callEvent(event);
    return event;
  }

  private static String name(@Nullable ItemStack item) {
    return PlainTextComponentSerializer.plainText()
        .serialize(
            Objects.requireNonNull(Objects.requireNonNull(item).getItemMeta().displayName()));
  }
}
