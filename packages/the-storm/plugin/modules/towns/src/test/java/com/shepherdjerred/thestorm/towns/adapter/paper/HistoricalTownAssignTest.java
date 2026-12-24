package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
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
  void adminHelpIsVisibleOnlyToStaff() throws InterruptedException {
    server.dispatchCommand(bob, "town admin help");
    assertThat(drain(bob)).noneMatch(line -> line.contains("/town admin assign"));

    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);
    assertThat(server.dispatchCommand(bob, "town admin help")).isTrue();
    var help = drain(bob);
    assertThat(help).anyMatch(line -> line.contains("/town admin assign <town> <player>"));
    assertThat(help).anyMatch(line -> line.contains("/town admin confirm"));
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
  void failedNewAssignmentCancelsThePreviousConfirmation() throws InterruptedException {
    plugin.know(CAROL, "Carol");
    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);
    assertThat(server.dispatchCommand(bob, "town admin assign Old_Hall Carol")).isTrue();
    awaitLine(bob, "Run /town admin confirm within 30 seconds.");

    assertThat(server.dispatchCommand(bob, "town admin assign Old_Hall Nobody")).isTrue();
    awaitLine(bob, "Nobody called Nobody has played here.");
    assertThat(server.dispatchCommand(bob, "town admin confirm")).isTrue();
    awaitLine(bob, "Nothing is waiting to be confirmed.");
  }

  @Test
  void olderLookupCannotRestoreAConfirmationAfterANewerRequest() throws InterruptedException {
    var delayed = new CompletableFuture<Optional<KnownPlayer>>();
    plugin.delayedNames.put("carol", delayed);
    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);

    assertThat(server.dispatchCommand(bob, "town admin assign Old_Hall Carol")).isTrue();
    assertThat(server.dispatchCommand(bob, "town admin assign Old_Hall Nobody")).isTrue();
    awaitLine(bob, "Nobody called Nobody has played here.");
    delayed.complete(Optional.of(new KnownPlayer(CAROL, "Carol", Instant.EPOCH)));
    assertThat(drain(bob)).noneMatch(line -> line.contains("Run /town admin confirm"));
    assertThat(server.dispatchCommand(bob, "town admin confirm")).isTrue();
    awaitLine(bob, "Nothing is waiting to be confirmed.");
  }

  @Test
  void aLateLookupFailureDoesNotCancelANewerAssignment() throws InterruptedException {
    var first = new CompletableFuture<Optional<KnownPlayer>>();
    var second = new CompletableFuture<Optional<KnownPlayer>>();
    plugin.delayedNames.put("missing", first);
    plugin.delayedNames.put("carol", second);
    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);

    assertThat(server.dispatchCommand(bob, "town admin assign Old_Hall Missing")).isTrue();
    assertThat(server.dispatchCommand(bob, "town admin assign Old_Hall Carol")).isTrue();
    first.complete(Optional.empty());
    awaitLine(bob, "Nobody called Missing has played here.");
    second.complete(Optional.of(new KnownPlayer(CAROL, "Carol", Instant.EPOCH)));
    awaitLine(bob, "Run /town admin confirm within 30 seconds.");
    assertThat(server.dispatchCommand(bob, "town admin confirm")).isTrue();
    awaitLine(bob, "Carol is now the mayor of Old_Hall.");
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
      plugin.awaitSaves();
    }
    return seen;
  }
}
