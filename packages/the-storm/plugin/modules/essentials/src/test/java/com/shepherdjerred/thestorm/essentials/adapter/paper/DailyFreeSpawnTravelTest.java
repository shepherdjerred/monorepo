package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.shepherdjerred.thestorm.essentials.testing.PaperHarness.messages;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.VisitPasses;
import com.shepherdjerred.thestorm.core.world.SpawnArrivals;
import com.shepherdjerred.thestorm.core.world.TravelIntents;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.EarningTips;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqBackStore;
import com.shepherdjerred.thestorm.essentials.app.GuardRegistry;
import com.shepherdjerred.thestorm.essentials.app.TeleportPayments;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import com.shepherdjerred.thestorm.essentials.testing.AllowAllProtection;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Location;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class DailyFreeSpawnTravelTest {

  @TempDir Path directory;
  private PaperHarness harness;
  private FakeWallets wallets;
  private TeleportPayments payments;
  private TeleportFlow flow;
  private PlayerMock alice;
  private Location spawnSpot;
  private Location wilderness;

  @BeforeEach
  void start() throws Exception {
    wallets = new FakeWallets();
    harness = PaperHarness.start(directory, wallets);
    alice = harness.server.addPlayer("Alice");
    alice.setOp(false);
    wallets.deposit(new AccountId.Player(alice.getUniqueId()), 100);
    var world = alice.getWorld();
    spawnSpot = new Location(world, 0.5, 5, 0.5);
    wilderness = new Location(world, 100.5, 5, 100.5);
    alice.teleport(wilderness);
    messages(alice);

    var runtime = TravelTestSupport.runtime(harness);
    payments = TravelTestSupport.payments(harness, wallets, TravelTestSupport.productionPricing());
    var spawnPos = new Position(world.getName(), 0.5, 5, 0.5, 0, 0);
    flow =
        new TeleportFlow(
            runtime,
            new TeleportFlow.Services(
                payments,
                new GuardRegistry(),
                new AllowAllProtection(),
                new BackRecorder(runtime, new JooqBackStore(harness.database), 5, harness.sealed),
                harness.sealed,
                harness.exits,
                nowhere(),
                spawnPos,
                spawnPos,
                new VisitPasses(),
                new TravelIntents(harness.clock),
                new EarningTips(harness.clock)),
            Duration.ofSeconds(3),
            (player, target) -> CompletableFuture.completedFuture(player.teleport(target)));
    flow.configureRtp(
        player ->
            CompletableFuture.completedFuture(harness.clock.instant().minus(Duration.ofDays(8))),
        CompletableFuture.completedFuture(null));
  }

  @AfterEach
  void close() {
    harness.close();
  }

  private List<String> runSpawn() {
    messages(alice);
    flow.start(Ticket.self(alice, TeleportKind.SPAWN, Destination.fixed(spawnSpot, "spawn")));
    var seen = new ArrayList<String>();
    harness.until(() -> {
      seen.addAll(messages(alice));
      return !flow.isBusy(alice.getUniqueId());
    });
    seen.addAll(messages(alice));
    return seen;
  }

  private List<String> runTpinfo(PlayerMock player, String command, String marker) {
    messages(player);
    player.performCommand(command);
    var seen = new ArrayList<String>();
    harness.until(() -> {
      seen.addAll(messages(player));
      return seen.stream().anyMatch(line -> line.contains(marker));
    });
    seen.addAll(messages(player));
    return seen;
  }

  @Test
  void firstSpawnIsFreeSecondChargesBaseAndPacificMidnightResets() {
    var balance = new AccountId.Player(alice.getUniqueId());

    var first = runSpawn();
    assertThat(first).anyMatch(line -> line.contains("Teleporting (today's free /spawn)."));
    assertThat(wallets.balanceOf(balance)).isEqualTo(100);
    assertThat(alice.getLocation().getX()).isEqualTo(0.5);
    assertThat(payments.history(alice.getUniqueId()).join().paidArrivals()).isEmpty();

    alice.teleport(wilderness);
    harness.clock.advance(Duration.ofSeconds(30));

    var second = runSpawn();
    assertThat(second).anyMatch(line -> line.contains("Spawn: 10 crystals"));
    assertThat(wallets.balanceOf(balance)).isEqualTo(90);
    assertThat(payments.history(alice.getUniqueId()).join().paidArrivals()).hasSize(1);

    // 2026-09-25T12:00:30Z is 05:00:30 PDT; 2026-09-26T07:00:00Z is midnight PDT the next day.
    alice.teleport(wilderness);
    harness.clock.set(Instant.parse("2026-09-26T07:00:00Z"));

    var nextDay = runSpawn();
    assertThat(nextDay).anyMatch(line -> line.contains("Teleporting (today's free /spawn)."));
    assertThat(wallets.balanceOf(balance)).isEqualTo(90);
  }

  @Test
  void spawnWhileAlreadyAtSpawnDoesNotConsumeDailyFreeAllowance() {
    var balance = new AccountId.Player(alice.getUniqueId());
    var day = payments.pricing().freeSpawn().dayOf(harness.clock.instant());
    alice.teleport(spawnSpot);

    var inSpawn = runSpawn();
    assertThat(inSpawn)
        .anyMatch(line -> line.contains("Teleporting."))
        .noneMatch(line -> line.contains("today's free /spawn"))
        .noneMatch(line -> line.contains("Don't move"));
    assertThat(wallets.balanceOf(balance)).isEqualTo(100);
    assertThat(payments.history(alice.getUniqueId()).join().freeSpawnsOn(day)).isZero();

    alice.teleport(wilderness);
    harness.clock.advance(Duration.ofSeconds(30));

    var fromWilderness = runSpawn();
    assertThat(fromWilderness)
        .anyMatch(line -> line.contains("Teleporting (today's free /spawn)."));
    assertThat(wallets.balanceOf(balance)).isEqualTo(100);
    assertThat(payments.history(alice.getUniqueId()).join().freeSpawnsOn(day)).isEqualTo(1);
  }

  @Test
  void cancelledWarmupDoesNotConsumeDailyFreeSpawn() {
    var day = payments.pricing().freeSpawn().dayOf(harness.clock.instant());

    flow.start(Ticket.self(alice, TeleportKind.SPAWN, Destination.fixed(spawnSpot, "spawn")));
    TravelTestSupport.waitForMessage(harness, alice, "Don't move");
    flow.damaged(alice);

    assertThat(flow.isBusy(alice.getUniqueId())).isFalse();
    assertThat(payments.history(alice.getUniqueId()).join().freeSpawnsOn(day)).isZero();
    assertThat(flow.status(alice).join().quote(TeleportKind.SPAWN).dailyFreeSpawn()).isTrue();
  }

  @Test
  void tpinfoShowsDailyFreeSpawnAvailabilityResetCountdownAndExemption() {
    var available = runTpinfo(alice, "tpinfo spawn", "Your daily free /spawn");
    assertThat(available)
        .anyMatch(line -> line.contains("/spawn: free, 30s, ready."))
        .anyMatch(line -> line.contains("Your daily free /spawn is available."));

    var homeOnly = runTpinfo(alice, "tpinfo home", "/home");
    assertThat(homeOnly).noneMatch(line -> line.contains("free /spawn"));

    runSpawn();
    alice.teleport(wilderness);
    harness.clock.advance(Duration.ofSeconds(30));

    var used = runTpinfo(alice, "tpinfo", "Your next free /spawn");
    assertThat(used)
        .anyMatch(line -> line.contains("/spawn: 10 crystals, 30s, ready."))
        .anyMatch(line -> line.contains("Your next free /spawn resets in 18h 59m 30s."));

    var staff = harness.server.addPlayer("Staff");
    staff.setOp(true);
    staff.teleport(wilderness);
    var exempt = runTpinfo(staff, "tpinfo spawn", "/spawn: free");
    assertThat(exempt)
        .anyMatch(line -> line.contains("/spawn: free"))
        .noneMatch(line -> line.contains("daily free /spawn"))
        .noneMatch(line -> line.contains("next free /spawn"));
  }

  private static SpawnArrivals nowhere() {
    return new SpawnArrivals() {
      @Override
      public int radius() {
        return 32;
      }

      @Override
      public boolean contains(Location location) {
        return false;
      }
    };
  }
}
