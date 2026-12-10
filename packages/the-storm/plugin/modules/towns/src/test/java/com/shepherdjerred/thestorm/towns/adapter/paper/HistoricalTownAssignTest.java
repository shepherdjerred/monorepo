package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Staff hand a town held in historical custody to a returning player with {@code /town admin
 * assign}, and players asking about that town learn how to reclaim it.
 */
final class HistoricalTownAssignTest extends AegisServer {

  private static final UUID CAROL = UUID.fromString("00000000-0000-4000-8000-0000000000c0");

  @Override
  TownsTestPlugin load() {
    TownsTestPlugin.heritage = Path.of("src/test/resources/heritage-custody.yml");
    return super.load();
  }

  @Test
  void playersAskingAboutAHistoricalTownLearnHowToReclaimIt() throws InterruptedException {
    assertThat(server.dispatchCommand(bob, "town info Old Hall")).isTrue();

    assertThat(awaitLine(bob, TownCommands.RECLAIM_HINT))
        .anyMatch(line -> line.contains("Mayor unassigned"));
  }

  @Test
  void playersWithoutTheAdminPermissionCannotAssign() throws InterruptedException {
    server.dispatchCommand(bob, "town admin assign Old_Hall Bob");
    server.dispatchCommand(bob, "town admin confirm");
    var seen = drain(bob);

    assertThat(seen).noneMatch(line -> line.contains("/town admin confirm within"));
    assertThat(seen).noneMatch(line -> line.contains("mayor of Old_Hall"));
    assertThat(server.dispatchCommand(bob, "town info Old_Hall")).isTrue();
    awaitLine(bob, TownCommands.RECLAIM_HINT);
  }

  @Test
  void staffAssignAReturningMayorAfterConfirming() throws InterruptedException {
    var carol = new PlayerMock(server, "Carol", CAROL);
    server.addPlayer(carol);
    plugin.know(CAROL, "Carol");
    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);

    assertThat(server.dispatchCommand(bob, "town admin confirm")).isTrue();
    awaitLine(bob, "Nothing is waiting to be confirmed.");
    assertThat(server.dispatchCommand(bob, "town admin assign Old_Hall Alice")).isTrue();
    awaitLine(bob, "Alice already belongs to a town.");
    assertThat(server.dispatchCommand(bob, "town admin assign Aegis Carol")).isTrue();
    awaitLine(bob, "Aegis already has a mayor.");

    assertThat(server.dispatchCommand(bob, "town admin assign old_hall Carol")).isTrue();
    awaitLine(bob, "Run /town admin confirm within 30 seconds.");
    assertThat(server.dispatchCommand(bob, "town admin confirm")).isTrue();
    awaitLine(bob, "Carol is now the mayor of Old_Hall.");
    awaitLine(carol, "Staff made you the mayor of Old_Hall.");

    assertThat(server.dispatchCommand(carol, "town")).isTrue();
    awaitLine(carol, "Old_Hall: owner Carol");
    assertThat(server.dispatchCommand(bob, "town info Old Hall")).isTrue();
    assertThat(awaitLine(bob, "1 members"))
        .noneMatch(line -> line.contains(TownCommands.RECLAIM_HINT));
  }

  @Test
  void anOfflinePlayerCanBeAssigned() throws InterruptedException {
    plugin.know(CAROL, "Carol");
    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);

    assertThat(server.dispatchCommand(bob, "town admin assign Old_Hall Carol")).isTrue();
    awaitLine(bob, "Run /town admin confirm within 30 seconds.");
    assertThat(server.dispatchCommand(bob, "town admin confirm")).isTrue();
    awaitLine(bob, "Carol is now the mayor of Old_Hall.");
    assertThat(server.dispatchCommand(bob, "town admin confirm")).isTrue();
    awaitLine(bob, "Nothing is waiting to be confirmed.");
  }

  /** Ticks the server a few times and returns every line {@code player} received. */
  private List<String> drain(PlayerMock player) throws InterruptedException {
    var seen = new ArrayList<String>();
    for (var tick = 0; tick < 20; tick++) {
      server.getScheduler().performOneTick();
      for (var message = player.nextComponentMessage();
          message != null;
          message = player.nextComponentMessage()) {
        seen.add(plain(message));
      }
      Thread.sleep(5);
    }
    return seen;
  }
}
