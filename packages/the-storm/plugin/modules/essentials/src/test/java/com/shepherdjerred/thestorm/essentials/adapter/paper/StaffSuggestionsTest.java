package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.suggestion.Suggestion;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.plugin.ServicePriority;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;

final class StaffSuggestionsTest {

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void suggestsEnumOptionsAndVisiblePlayersByArgumentPosition() throws Exception {
    var server = MockBukkit.mock();
    server.addPlayer("Alice");
    server.addPlayer("Bob");
    var sender = server.getConsoleSender();

    var firstArg =
        StaffSuggestions.suggest(
                sender,
                "gamemode",
                List.of("<survival|creative|adventure|spectator>", "[player]"),
                new SuggestionsBuilder("/gm c", 4))
            .get()
            .getList()
            .stream()
            .map(Suggestion::getText)
            .toList();
    assertThat(firstArg).containsExactly("creative");

    var secondArg =
        StaffSuggestions.suggest(
                sender,
                "gamemode",
                List.of("<survival|creative|adventure|spectator>", "[player]"),
                new SuggestionsBuilder("/gm creative a", 4))
            .get()
            .getList()
            .stream()
            .map(Suggestion::getText)
            .toList();
    assertThat(secondArg).containsExactly("Alice");
  }

  @Test
  void suggestsLoadedWorldNamesForWorldCommand() throws Exception {
    var server = MockBukkit.mock();
    server.addSimpleWorld("frontier");
    server.addSimpleWorld("skylands");
    var sender = server.getConsoleSender();

    var worlds =
        StaffSuggestions.suggest(
                sender, "world", List.of("<name>"), new SuggestionsBuilder("/world s", 7))
            .get()
            .getList()
            .stream()
            .map(Suggestion::getText)
            .toList();
    assertThat(worlds).containsExactly("skylands");
  }

  private record Alias(UUID owner, String nickname) implements Nicknames {
    @Override
    public Optional<UUID> named(String name) {
      return nickname.equalsIgnoreCase(name) ? Optional.of(owner) : Optional.empty();
    }

    @Override
    public String display(UUID player, String accountName) {
      return owner.equals(player) ? nickname : accountName;
    }
  }

  @Test
  void bothTeleportSlotsCompleteVisibleNicknamesAndAccountNames() {
    var server = MockBukkit.mock();
    var viewer = server.addPlayer("Viewer");
    var target = server.addPlayer("Alice");
    var plugin = MockBukkit.createMockPlugin();
    server
        .getServicesManager()
        .register(
            Nicknames.class,
            new Alias(target.getUniqueId(), "Maple"),
            plugin,
            ServicePriority.Normal);
    var slots = List.of("<player>", "[destination]");
    for (var input : List.of("/tp mA", "/tp Viewer mA")) {
      var suggestions =
          StaffSuggestions.suggest(viewer, "tp", slots, new SuggestionsBuilder(input, 4)).join();
      assertThat(suggestions.getList()).extracting(Suggestion::getText).containsExactly("Maple");
      assertThat(suggestions.getRange().getStart()).isEqualTo(input.indexOf("mA"));
    }
    assertThat(PlayerHandles.visibleNames(viewer)).contains("Alice", "Maple");
    PlayerVisibility.set(target, true);
    try {
      assertThat(PlayerHandles.visibleNames(viewer)).doesNotContain("Alice", "Maple");
    } finally {
      PlayerVisibility.set(target, false);
    }
  }

  @Test
  void exactAccountWinsEvenDuringNicknameCleanup() {
    var server = MockBukkit.mock();
    var target = server.addPlayer("Alice");
    var plugin = MockBukkit.createMockPlugin();
    server
        .getServicesManager()
        .register(
            Nicknames.class,
            new Alias(target.getUniqueId(), "Maple"),
            plugin,
            ServicePriority.Normal);
    assertThat(PlayerHandles.online(server, "mApLe")).contains(target);
    assertThat(PlayerHandles.online(server, "map")).isEmpty();
    assertThat(PlayerHandles.online(server, target.getUniqueId().toString())).contains(target);
    assertThat(PlayerHandles.online(server, "1-1-1-1-1")).isEmpty();
    var account = server.addPlayer("Maple");
    assertThat(PlayerHandles.online(server, "Maple")).contains(account);
    assertThat(PlayerHandles.names(target)).containsExactly("Alice");
    target.disconnect();
    assertThat(PlayerHandles.online(server, target.getUniqueId().toString())).isEmpty();
  }

  @Test
  void teleportResolvesNicknameBeforeCheckingTheTargetsWorld(@TempDir Path directory) {
    try (var harness = PaperHarness.start(directory, new FakeWallets())) {
      var staff = harness.server.addPlayer("Moderator");
      staff.setOp(true);
      var target = harness.server.addPlayer("Alice");
      harness.services.provide(Nicknames.class, new Alias(target.getUniqueId(), "Maple"));
      var arena = harness.server.addSimpleWorld("arena");
      arena.loadChunk(0, 0);
      harness.sealed.seal("arena");
      target.teleport(new Location(arena, 0.5, 5, 0.5));

      for (var input : List.of("tp mAPLe", "tp Moderator Maple", "tp " + target.getUniqueId())) {
        staff.performCommand(input);
        harness.awaitMessage(staff, "That player's world is sealed.");
      }
    }
  }
}
