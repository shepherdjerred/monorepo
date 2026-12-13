package com.shepherdjerred.thestorm.messages.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.status.GameDiscovery;
import java.util.List;
import java.util.stream.IntStream;
import org.bukkit.Material;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class GamesMenuTest {
  private ServerMock server;
  private GameDiscovery discovery;
  private GamesMenu menu;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    discovery = new GameDiscovery();
    var plugin = MockBukkit.createMockPlugin();
    menu = new GamesMenu(plugin, discovery, new PaperScheduler(plugin));
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void emptyCatalogExplainsThatNoGamesAreAvailable() {
    var player = server.addPlayer();
    menu.open(player, 0);
    assertThat(requireNonNull(player.getOpenInventory().getTopInventory().getItem(22)).getType())
        .isEqualTo(Material.BARRIER);
  }

  @Test
  void explainsWhenAnotherGamePreventsOpeningTheMenu() {
    var player = server.addPlayer();
    var plugin = MockBukkit.createMockPlugin();
    var unavailable =
        new GamesMenu(plugin, discovery, new PaperScheduler(plugin), (actor, inventory) -> false);
    unavailable.open(player, 0);
    assertThat(
            net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText()
                .serialize(requireNonNull(player.nextComponentMessage())))
        .contains("The games menu is unavailable here.");
  }

  @Test
  void staleSelectionIsCancelledAndRefreshesInsteadOfJoining() {
    discovery.register(
        "snd",
        () -> List.of(new GameDiscovery.Game("snd", "Search and Destroy", "rwf join", "Waiting")));
    var player = server.addPlayer();
    menu.open(player, 0);
    discovery.unregister("snd");
    var click =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            0,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    menu.click(click);
    assertThat(click.isCancelled()).isTrue();
    server.getScheduler().performOneTick();
    assertThat(requireNonNull(player.getOpenInventory().getTopInventory().getItem(22)).getType())
        .isEqualTo(Material.BARRIER);
  }

  @Test
  void pageControlsDoNotReplaceAnotherInventoryThePlayerOpened() {
    discovery.register(
        "many",
        () ->
            IntStream.range(0, 46)
                .mapToObj(index ->
                    new GameDiscovery.Game("game:" + index, "Game " + index, "games", "Waiting"))
                .toList());
    var player = server.addPlayer();
    menu.open(player, 0);
    var view = player.getOpenInventory();
    assertThat(requireNonNull(view.getTopInventory().getItem(53)).getType())
        .isEqualTo(Material.ARROW);
    var click =
        new InventoryClickEvent(
            view, InventoryType.SlotType.CONTAINER, 53, ClickType.LEFT, InventoryAction.PICKUP_ALL);
    menu.click(click);
    assertThat(click.isCancelled()).isTrue();
    var replacement = server.createInventory(null, 9);
    player.openInventory(replacement);
    server.getScheduler().performOneTick();
    assertThat(player.getOpenInventory().getTopInventory()).isEqualTo(replacement);
  }

  @Test
  void nextPageShowsRemainingGamesAndPreviousControl() {
    discovery.register(
        "many",
        () ->
            IntStream.range(0, 46)
                .mapToObj(index ->
                    new GameDiscovery.Game("game:" + index, "Game " + index, "games", "Waiting"))
                .toList());
    var player = server.addPlayer();
    menu.open(player, 0);
    var click =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            53,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    menu.click(click);
    server.getScheduler().performOneTick();
    var inventory = player.getOpenInventory().getTopInventory();
    assertThat(requireNonNull(inventory.getItem(0)).getType()).isEqualTo(Material.IRON_SWORD);
    assertThat(inventory.getItem(1)).isNull();
    assertThat(requireNonNull(inventory.getItem(45)).getType()).isEqualTo(Material.ARROW);
    assertThat(inventory.getItem(53)).isNull();
  }
}
