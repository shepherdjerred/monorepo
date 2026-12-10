package com.shepherdjerred.thestorm.returning.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;

import com.shepherdjerred.thestorm.returning.app.LegacyPlayers;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;
import org.bukkit.plugin.PluginDescriptionFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * {@code /legacy} on MockBukkit with the shipped roster and a real SQLite store. Replies follow a
 * lookup off the main thread, so tests tick until the expected line arrives.
 */
final class LegacyCommandsTest {

  private static final UUID XIGUA = UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0");

  @TempDir Path directory;

  private ServerMock server;
  private ReturningTestPlugin plugin;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    ReturningTestPlugin.directory = directory;
    plugin =
        MockBukkit.loadWith(
            ReturningTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", ReturningTestPlugin.class.getName()));
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private LegacyPlayers legacy() {
    return plugin.services.require(LegacyPlayers.class);
  }

  private static List<String> drain(PlayerMock player) {
    var seen = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      seen.add(PlainTextComponentSerializer.plainText().serialize(message));
    }
    return seen;
  }

  private List<String> awaitLine(PlayerMock player, String text) throws InterruptedException {
    var seen = new ArrayList<String>();
    for (var attempt = 0; attempt < 400; attempt++) {
      server.getScheduler().performOneTick();
      seen.addAll(drain(player));
      if (seen.stream().anyMatch(line -> line.contains(text))) {
        return seen;
      }
      Thread.sleep(5);
    }
    return fail("%s never saw \"%s\"; saw %s", player.getName(), text, seen);
  }

  private PlayerMock staff() {
    var staff = server.addPlayer("Staff");
    staff.setOp(true);
    plugin.players.joined(staff.getUniqueId(), "Staff");
    return staff;
  }

  @Test
  void registersAnOperatorOnlyPermissionAndRemovesItOnDisable() {
    assertThat(server.getPluginManager().getPermission(ReturningPermissions.ADMIN))
        .extracting(Permission::getDefault)
        .isEqualTo(PermissionDefault.OP);

    server.getPluginManager().disablePlugin(plugin);

    assertThat(server.getPluginManager().getPermission(ReturningPermissions.ADMIN)).isNull();
  }

  @Test
  void catalogHelpRemainsStaffOnly() {
    var player = server.addPlayer("Visitor");
    server.dispatchCommand(player, "legacy help");
    assertThat(drain(player)).noneMatch(line -> line.contains("legacy check"));

    var staff = staff();
    server.dispatchCommand(staff, "legacy help");
    assertThat(drain(staff)).anyMatch(line -> line.contains("/legacy check <player>"));
  }

  @Test
  void playersWithoutThePermissionCannotGrant() throws Exception {
    var player = server.addPlayer("Mallory");
    plugin.players.joined(player.getUniqueId(), "Mallory");

    server.dispatchCommand(player, "legacy add Mallory trust me");
    for (var tick = 0; tick < 20; tick++) {
      server.getScheduler().performOneTick();
      Thread.sleep(5);
    }

    assertThat(legacy().isLegacy(player.getUniqueId())).isFalse();
    assertThat(drain(player)).noneMatch(line -> line.startsWith("[Legacy]"));
  }

  @Test
  void checkShowsTheArchivedProfileOfAJoinedPlayer() throws Exception {
    plugin.players.joined(XIGUA, "XiguaJerred");
    var staff = staff();

    server.dispatchCommand(staff, "legacy check XiguaJerred");

    assertThat(awaitLine(staff, "Old forum name"))
        .containsExactly(
            "[Legacy]: XiguaJerred is a legacy player: archived as RiotShielder, first seen in"
                + " main-map1-2015-07-09.",
            "[Legacy]: Old forum name: RiotShielder.");
  }

  @Test
  void checkFindsAnArchivedNameThatHasNotJoined() throws Exception {
    var staff = staff();

    server.dispatchCommand(staff, "legacy check riotshielder");

    assertThat(awaitLine(staff, "has not joined since the revival"))
        .first()
        .asString()
        .contains("RiotShielder (" + XIGUA + ") is on the legacy roster");

    server.dispatchCommand(staff, "legacy check " + XIGUA);
    assertThat(awaitLine(staff, "Old forum name"))
        .containsExactly(
            "[Legacy]: RiotShielder ("
                + XIGUA
                + ") is on the legacy roster, first seen in main-map1-2015-07-09, but has not"
                + " joined since the revival.",
            "[Legacy]: Old forum name: RiotShielder.");
  }

  @Test
  void staffCanGrantCheckAndRemoveAMissedPlayer() throws Exception {
    var missed = UUID.randomUUID();
    plugin.players.joined(missed, "Missed");
    var staff = staff();

    server.dispatchCommand(staff, "legacy check Missed");
    assertThat(awaitLine(staff, "not a legacy player"))
        .containsExactly("[Legacy]: Missed is not a legacy player.");

    server.dispatchCommand(staff, "legacy add Missed played 2014, screenshot in #staff");
    assertThat(awaitLine(staff, "now a legacy player"))
        .containsExactly("[Legacy]: Missed is now a legacy player.");
    assertThat(legacy().isLegacy(missed)).isTrue();
    assertThat(legacy().grant(missed).orElseThrow().grantedBy())
        .isEqualTo(staff.getUniqueId().toString());

    server.dispatchCommand(staff, "legacy check " + missed);
    assertThat(awaitLine(staff, "Reason"))
        .containsExactly(
            "[Legacy]: Missed is a legacy player by staff grant from "
                + staff.getUniqueId()
                + " on 2026-12-09.",
            "[Legacy]: Reason: played 2014, screenshot in #staff");

    server.dispatchCommand(staff, "legacy add Missed");
    assertThat(awaitLine(staff, "already"))
        .contains("[Legacy]: Missed already has a legacy grant.");

    server.dispatchCommand(staff, "legacy remove Missed");
    assertThat(awaitLine(staff, "Removed")).contains("[Legacy]: Removed Missed's legacy grant.");
    assertThat(legacy().isLegacy(missed)).isFalse();
  }

  @Test
  void theArchivedRosterCannotBeChangedInGame() throws Exception {
    plugin.players.joined(XIGUA, "XiguaJerred");
    var staff = staff();

    server.dispatchCommand(staff, "legacy remove XiguaJerred");
    assertThat(awaitLine(staff, "archive roster"))
        .contains(
            "[Legacy]: XiguaJerred is on the archive roster; only a regenerated roster can change"
                + " that.");

    server.dispatchCommand(staff, "legacy add XiguaJerred");
    assertThat(awaitLine(staff, "already on the archive roster"))
        .contains("[Legacy]: XiguaJerred is already on the archive roster.");
    assertThat(legacy().isLegacy(XIGUA)).isTrue();
  }

  @Test
  void unknownPlayersAreReported() throws Exception {
    var staff = staff();

    server.dispatchCommand(staff, "legacy add Nobody");

    assertThat(awaitLine(staff, "has not joined"))
        .contains("[Legacy]: Nobody has not joined The Storm since its revival.");
  }
}
