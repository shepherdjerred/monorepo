package com.shepherdjerred.thestorm.arena;

import static com.shepherdjerred.thestorm.arena.ArenaHarness.messages;
import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.ComponentIteratorType;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.meta.PotionMeta;
import org.bukkit.potion.PotionType;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** The same private roster, ready checks and rules through chat and inventory actions. */
final class DuelMenuPaperTest {
  @TempDir Path directory;

  @Test
  void aPrivateLobbyOnlyDisclosesItsRosterToInvitedPlayers() {
    try (var harness = ArenaHarness.prepare(directory)) {
      harness.announceGames = true;
      harness.enable(directory);
      var host = harness.server.addPlayer("Alice");
      var guest = harness.server.addPlayer("Bob");
      var stranger = harness.server.addPlayer("Cara");
      harness.until(() -> {
        host.performCommand("duel host 1v1 byo private");
        return messages(host).stream().anyMatch(m -> m.contains("Alice is hosting"));
      });
      harness.server.getScheduler().performTicks(3);
      stranger.performCommand("duel status");
      stranger.performCommand("duel join blue");
      assertThat(messages(stranger))
          .anyMatch(m -> m.contains("invite-only"))
          .noneMatch(m -> m.contains("Alice") || m.contains("[Games]"));

      host.performCommand("duel invite Bob");
      assertThat(buttons(guest))
          .contains(
              "/duel copper-gulch", "/duel join red copper-gulch", "/duel join blue copper-gulch");
      guest.performCommand("duel join blue");
      assertThat(buttons(guest)).contains("/duel ready");
      guest.performCommand("duel set gear fair");
      guest.performCommand("duel invite Cara");
      assertThat(messages(guest)).filteredOn(m -> m.contains("Only the host")).hasSize(2);
      guest.performCommand("duel ready");
      assertThat(buttons(guest)).contains("/duel unready");
      host.performCommand("duel set lives 3");
      guest.performCommand("duel status");
      assertThat(messages(guest))
          .anyMatch(m -> m.contains("Lives per round  •  3"))
          .anyMatch(m -> m.contains("… Bob"));
      host.performCommand("duel set visibility public");
      harness.until(() ->
          messages(stranger).stream().anyMatch(m -> m.contains("[Games]") && m.contains("Alice")));
    }
  }

  @Test
  void inventoryButtonsHostInviteJoinAndUpdateTheSameRulesAsChat() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var guest = harness.server.addPlayer("Bob");
      host.performCommand("duel");
      assertThat(label(host, 13)).contains("Set up a duel");
      var sword = requireNonNull(host.getOpenInventory().getTopInventory().getItem(13));
      assertThat(sword.getItemMeta().getItemFlags()).contains(ItemFlag.HIDE_ATTRIBUTES);
      confirmPrivateFair(harness, host);
      assertThat(label(host, 30)).contains("Private");
      click(host, 47, ClickType.LEFT);
      assertThat(label(host, 9)).contains("Bob");
      click(host, 9, ClickType.LEFT);
      guest.performCommand("duel");
      click(guest, 3, ClickType.LEFT);
      click(guest, 16, ClickType.LEFT);
      click(guest, 13, ClickType.LEFT);
      assertThat(label(guest, 13)).isEqualTo("Unready");
      click(guest, 13, ClickType.LEFT);
      assertThat(label(guest, 13)).isEqualTo("Ready");
      click(guest, 13, ClickType.LEFT);

      click(guest, 33, ClickType.LEFT);
      assertThat(label(host, 33)).endsWith("1");
      click(host, 33, ClickType.RIGHT);
      assertThat(label(guest, 33)).endsWith("5");
      assertThat(label(guest, 13)).isEqualTo("Ready");
      host.performCommand("duel set spells on");
      assertThat(messages(host)).anyMatch(m -> m.contains("only with BYO"));
      click(host, 29, ClickType.LEFT);
      click(host, 43, ClickType.LEFT);
      guest.performCommand("duel status");
      assertThat(messages(guest))
          .anyMatch(m -> m.contains("Spells  •  Off") && m.contains("Skills  •  On"));
      var roster = guest.getOpenInventory().getTopInventory();
      click(host, 51, ClickType.LEFT);
      assertThat(guest.getOpenInventory().getTopInventory()).isNotSameAs(roster);
      assertThat(messages(guest)).anyMatch(m -> m.contains("Duel cancelled"));
      assertThat(host.getInventory().isEmpty()).isTrue();
      assertThat(guest.getInventory().isEmpty()).isTrue();
    }
  }

  @Test
  void previewIsReadOnlyAndAHostKitChangeClearsReadyBeforeEquippingBothTeams() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var guest = harness.server.addPlayer("Bob");
      openLobby(harness, host);
      guest.performCommand("duel join blue");
      guest.performCommand("duel");
      assertThat(label(guest, 31)).endsWith("Sword");
      click(guest, 53, ClickType.LEFT);
      assertThat(label(guest, 12)).isEqualTo("Alchemist");
      click(guest, 12, ClickType.LEFT);
      var healing = requireNonNull(guest.getOpenInventory().getTopInventory().getItem(11));
      assertThat(healing.getType()).isEqualTo(Material.SPLASH_POTION);
      assertThat(((PotionMeta) healing.getItemMeta()).getBasePotionType())
          .isEqualTo(PotionType.STRONG_HEALING);
      click(guest, 11, ClickType.LEFT);
      assertThat(guest.getInventory().isEmpty()).isTrue();
      click(guest, 31, ClickType.LEFT);
      click(guest, 31, ClickType.LEFT);
      click(guest, 13, ClickType.LEFT);
      assertThat(label(guest, 13)).isEqualTo("Unready");
      guest.performCommand("duel set kit archer");
      assertThat(label(guest, 31)).endsWith("Sword");
      host.performCommand("duel set kit archer");
      assertThat(label(guest, 31)).endsWith("Archer");
      assertThat(label(guest, 13)).isEqualTo("Ready");
      guest.performCommand("duel ready");
      host.performCommand("duel ready");
      harness.until(() -> guest.getLocation().getBlockZ() == 182);
      assertThat(host.getInventory().getContents())
          .containsExactly(guest.getInventory().getContents());
      var arrows = requireNonNull(host.getInventory().getItem(2));
      assertThat(arrows.getType()).isEqualTo(Material.ARROW);
      assertThat(arrows.getAmount()).isEqualTo(24);
      assertThat(requireNonNull(host.getInventory().getChestplate()).getType())
          .isEqualTo(Material.CHAINMAIL_CHESTPLATE);
    }
  }

  @Test
  void bothPlayersCanEnterFromTheMenuWithoutLeavingAnInventoryOpenAtCapture() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var guest = harness.server.addPlayer("Bob");
      openLobby(harness, host);
      guest.performCommand("duel");
      click(guest, 3, ClickType.LEFT);
      click(guest, 16, ClickType.LEFT);
      click(guest, 13, ClickType.LEFT);
      assertThat(guest.getInventory().isEmpty()).isTrue();
      click(host, 13, ClickType.LEFT);
      harness.until(() -> host.getLocation().getBlockZ() == 182);
      assertThat(host.getLocation().getBlockX()).isEqualTo(75);
      assertThat(guest.getLocation().getBlockX()).isEqualTo(99);
      assertThat(guest.getLocation().getBlockZ()).isEqualTo(182);
      assertThat(guest.getInventory().contains(Material.IRON_SWORD)).isTrue();
      guest.performCommand("duel leave");
      assertThat(guest.getInventory().isEmpty()).isTrue();
      assertThat(host.getInventory().isEmpty()).isTrue();
    }
  }

  @ParameterizedTest
  @ValueSource(strings = {"duel leave", "arena leave", "disconnect"})
  void guestsLeavingResetReadyChecksAndRefreshObservers(String action) {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var guest = harness.server.addPlayer("Bob");
      var observer = harness.server.addPlayer("Cara");
      openLobby(harness, host);
      guest.performCommand("duel join blue");
      host.performCommand("duel ready");
      guest.performCommand("duel");
      observer.performCommand("duel copper-gulch");
      assertThat(label(host, 13)).isEqualTo("Unready");
      assertThat(label(observer, 25)).isEqualTo("Bob");
      var previous = guest.getOpenInventory().getTopInventory();
      if (action.equals("disconnect")) guest.disconnect();
      else {
        guest.performCommand(action);
        assertThat(guest.getOpenInventory().getTopInventory()).isNotSameAs(previous);
      }
      assertThat(messages(host))
          .filteredOn(m -> m.contains("left the lobby. Everyone must ready up again."))
          .hasSize(1);
      assertThat(label(host, 13)).isEqualTo("Ready");
      assertThat(label(observer, 25)).isEqualTo("Join Blue");
    }
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void expirationAndHostDisconnectCloseAllLobbyViews(boolean expires) {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var guest = harness.server.addPlayer("Bob");
      var observer = harness.server.addPlayer("Cara");
      openLobby(harness, host);
      guest.performCommand("duel join blue");
      guest.performCommand("duel");
      observer.performCommand("duel copper-gulch");
      var roster = guest.getOpenInventory().getTopInventory();
      var preview = observer.getOpenInventory().getTopInventory();
      if (expires) harness.clock.advance(Duration.ofMinutes(5));
      else host.disconnect();
      var reason = expires ? "lobby expired" : "Duel cancelled";
      harness.until(() -> messages(guest).stream().anyMatch(m -> m.contains(reason)));
      assertThat(guest.getOpenInventory().getTopInventory()).isNotSameAs(roster);
      assertThat(observer.getOpenInventory().getTopInventory()).isNotSameAs(preview);
    }
  }

  private static void openLobby(ArenaHarness harness, PlayerMock host) {
    harness.until(() -> {
      host.performCommand("duel host 1v1 fair");
      return messages(host).stream().anyMatch(m -> m.contains("Alice is hosting"));
    });
    host.performCommand("duel");
  }

  @Test
  void thePickerShowsPublicTeamsAndOnlyRevealsAPrivateRosterAfterInvitation() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var other = harness.server.addPlayer("Bob");
      var guest = harness.server.addPlayer("Cara");
      openLobby(harness, host);
      other.performCommand("duel");
      click(other, 5, ClickType.LEFT);
      assertThat(label(other, 31)).endsWith("Fort Ember");
      confirmPrivateFair(harness, other);
      assertThat(label(other, 30)).endsWith("Private");
      guest.performCommand("duel");
      assertThat(label(guest, 1)).isEqualTo("The Pit");
      assertThat(label(guest, 3)).isEqualTo("Copper Gulch");
      var picker = guest.getOpenInventory().getTopInventory();
      click(guest, 5, ClickType.LEFT);
      assertThat(guest.getOpenInventory().getTopInventory()).isSameAs(picker);
      guest.performCommand("duel status fort-ember");
      assertThat(messages(guest))
          .anyMatch(m -> m.contains("invite-only"))
          .noneMatch(m -> m.contains("Bob"));
      click(guest, 3, ClickType.LEFT);
      assertThat(label(guest, 19)).isEqualTo("Alice");
      click(guest, 45, ClickType.LEFT);
      other.performCommand("duel invite Cara");
      assertThat(buttons(guest)).contains("/duel fort-ember", "/duel join blue fort-ember");
      click(guest, 5, ClickType.LEFT);
      assertThat(label(guest, 19)).isEqualTo("Bob");
      click(guest, 16, ClickType.LEFT);
      guest.performCommand("duel ready");
      var independent = guest.getOpenInventory().getTopInventory();
      host.performCommand("duel leave");
      assertThat(guest.getOpenInventory().getTopInventory()).isSameAs(independent);
      assertThat(label(guest, 13)).isEqualTo("Unready");
      guest.performCommand("duel status");
      assertThat(messages(guest)).anyMatch(m -> m.contains("Bob is hosting 1v1 at Fort Ember"));
    }
  }

  @Test
  void randomUsesTheRemainingVacancyAndCommandsRouteToTheirOwnDuel() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var other = harness.server.addPlayer("Bob");
      var third = harness.server.addPlayer("Cara");
      var guest = harness.server.addPlayer("Dan");
      openLobby(harness, host);
      other.performCommand("duel host 2v2 byo private fort-ember");
      third.performCommand("duel host 1v1 fair random");
      assertThat(messages(third)).anyMatch(m -> m.contains("Cara is hosting 1v1 at The Pit"));
      guest.performCommand("duel host 1v1 byo random");
      assertThat(messages(guest)).anyMatch(m -> m.contains("All arenas are in use"));
      guest.performCommand("duel join blue the-pit");
      guest.performCommand("duel join blue copper-gulch");
      guest.performCommand("duel status");
      assertThat(messages(guest)).anyMatch(m -> m.contains("Cara is hosting 1v1 at The Pit"));
      host.performCommand("duel status");
      assertThat(messages(host)).anyMatch(m -> m.contains("Blue • open"));
      guest.performCommand("duel leave");
      host.performCommand("duel leave");
      guest.performCommand("duel");
      click(guest, 7, ClickType.LEFT);
      assertThat(label(guest, 31)).endsWith("Random");
      click(guest, 13, ClickType.LEFT);
      click(guest, 49, ClickType.LEFT);
      click(guest, 22, ClickType.LEFT);
      click(guest, 49, ClickType.LEFT);
      assertThat(label(guest, 49)).contains("1v1", "BYO");
      click(guest, 49, ClickType.LEFT);
      guest.performCommand("duel status");
      assertThat(messages(guest)).anyMatch(m -> m.contains("Dan is hosting 1v1 at Copper Gulch"));
    }
  }

  @Test
  void aDeferredReadyClickCannotAcceptAChangeThePlayerHasNotSeen() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var guest = harness.server.addPlayer("Bob");
      openLobby(harness, host);
      guest.performCommand("duel join blue");
      guest.performCommand("duel");
      queueClick(guest, 13, ClickType.LEFT);
      host.performCommand("duel set wins 2");
      harness.server.getScheduler().performOneTick();
      assertThat(label(guest, 13)).isEqualTo("Ready");
      assertThat(label(guest, 32)).endsWith("2");
      click(guest, 13, ClickType.SHIFT_LEFT);
      assertThat(label(guest, 13)).isEqualTo("Ready");
    }
  }

  private static void confirmPrivateFair(ArenaHarness harness, PlayerMock player) {
    click(player, 13, ClickType.LEFT);
    click(player, 24, ClickType.LEFT);
    assertThat(label(player, 24)).contains("Private");
    click(player, 49, ClickType.LEFT);
    assertThat(label(player, 4)).contains("Fair");
    click(player, 49, ClickType.LEFT);
    click(player, 49, ClickType.LEFT);
    assertThat(label(player, 49)).contains("1v1", "Sword");
    assertThat(messages(player)).noneMatch(line -> line.contains("is hosting"));
    harness.until(() -> {
      if (player.getOpenInventory().getTopInventory().getItem(30) != null) return true;
      click(player, 49, ClickType.LEFT);
      return false;
    });
  }

  static void click(PlayerMock player, int slot, ClickType type) {
    queueClick(player, slot, type);
    player.getServer().getScheduler().performOneTick();
  }

  private static void queueClick(PlayerMock player, int slot, ClickType type) {
    var click =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            slot,
            type,
            InventoryAction.PICKUP_ALL);
    player.getServer().getPluginManager().callEvent(click);
    assertThat(click.isCancelled()).isTrue();
  }

  static String label(PlayerMock player, int slot) {
    var icon = requireNonNull(player.getOpenInventory().getTopInventory().getItem(slot));
    assertThat(icon.getType()).isNotEqualTo(Material.AIR);
    return PlainTextComponentSerializer.plainText()
        .serialize(requireNonNull(icon.getItemMeta().displayName()));
  }

  static List<String> buttons(PlayerMock player) {
    var commands = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      for (var part : message.iterable(ComponentIteratorType.DEPTH_FIRST)) {
        var event = part.clickEvent();
        if (event != null
            && ClickEvent.Action.RUN_COMMAND.equals(event.action())
            && event.payload() instanceof ClickEvent.Payload.Text text) commands.add(text.value());
      }
    }
    return commands;
  }
}
