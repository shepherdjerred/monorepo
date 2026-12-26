package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.shepherdjerred.thestorm.essentials.testing.PaperHarness.messages;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqBackStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqTeleportAttemptStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqTeleportUsageStore;
import com.shepherdjerred.thestorm.essentials.app.GuardRegistry;
import com.shepherdjerred.thestorm.essentials.app.TeleportPayments;
import com.shepherdjerred.thestorm.essentials.app.TeleportTravel;
import com.shepherdjerred.thestorm.essentials.domain.config.EssentialsConfig;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPricer;
import com.shepherdjerred.thestorm.essentials.testing.AllowAllProtection;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class SharedTravelTest {
  @TempDir Path directory;
  PaperHarness harness;
  FakeWallets wallets;
  TeleportPayments payments;
  PaperRuntime runtime;
  TeleportFlow flow;
  PlayerMock alice;
  Instant firstSeen;

  @BeforeEach
  void start() throws Exception {
    wallets = new FakeWallets();
    harness = PaperHarness.start(directory, wallets);
    alice = harness.server.addPlayer("Alice");
    alice.setOp(false);
    wallets.deposit(new AccountId.Player(alice.getUniqueId()), 2000);
    messages(alice);
    var plugin = harness.server.getPluginManager().getPlugin("TheStorm");
    runtime =
        new PaperRuntime(
            harness.server,
            new PaperScheduler(plugin),
            harness.clock,
            plugin.getComponentLogger(),
            com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled());
    var path = Path.of("../../../server/owned/plugins/TheStorm/essentials.yml");
    var config =
        StrictYaml.parse(path.toString(), Files.readString(path), EssentialsConfig.class)
            .fold(
                value -> value,
                error -> {
                  throw new AssertionError(error);
                });
    payments =
        new TeleportPayments(
            new TeleportPricer(config.teleports().pricing()),
            new TeleportPayments.Stores(
                new JooqTeleportUsageStore(harness.database),
                new JooqTeleportAttemptStore(harness.database)),
            wallets,
            harness.clock);
    firstSeen = harness.clock.instant().minus(Duration.ofDays(8));
    flow = build(CompletableFuture.completedFuture(null));
  }

  private TeleportFlow build(CompletableFuture<Void> recovery) {
    var shared =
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
                new com.shepherdjerred.thestorm.essentials.domain.place.Position(
                    "unused", 0, 64, 0, 0, 0),
                new com.shepherdjerred.thestorm.essentials.domain.place.Position(
                    "unused", 0, 64, 0, 0, 0),
                new com.shepherdjerred.thestorm.core.players.VisitPasses(),
                new com.shepherdjerred.thestorm.core.world.TravelIntents(
                    java.time.InstantSource.system()),
                new com.shepherdjerred.thestorm.economy.app.EarningTips(
                    java.time.InstantSource.system())),
            Duration.ofSeconds(3),
            (player, target) -> CompletableFuture.completedFuture(player.teleport(target)));
    shared.configureRtp(player -> CompletableFuture.completedFuture(firstSeen), recovery);
    return shared;
  }

  private TeleportFlow buildWithoutRtp() {
    return new TeleportFlow(
        runtime,
        new TeleportFlow.Services(
            payments,
            new GuardRegistry(),
            new AllowAllProtection(),
            new BackRecorder(runtime, new JooqBackStore(harness.database), 5, harness.sealed),
            harness.sealed,
            harness.exits,
            nowhere(),
            new com.shepherdjerred.thestorm.essentials.domain.place.Position(
                "unused", 0, 64, 0, 0, 0),
            new com.shepherdjerred.thestorm.essentials.domain.place.Position(
                "unused", 0, 64, 0, 0, 0),
            new com.shepherdjerred.thestorm.core.players.VisitPasses(),
            new com.shepherdjerred.thestorm.core.world.TravelIntents(
                java.time.InstantSource.system()),
            new com.shepherdjerred.thestorm.economy.app.EarningTips(
                java.time.InstantSource.system())),
        Duration.ofSeconds(3),
        (player, target) -> CompletableFuture.completedFuture(player.teleport(target)));
  }

  @AfterEach
  void close() {
    harness.close();
  }

  private Location landing() {
    return new Location(alice.getWorld(), 10.5, 5, 10.5);
  }

  private void rtp() {
    flow.travel(
        alice,
        TeleportKind.RTP,
        "wilderness",
        () ->
            CompletableFuture.completedFuture(
                Result.ok(new TeleportTravel.Landing(landing(), () -> {}, () -> {}))));
    harness.until(() -> !flow.isBusy(alice.getUniqueId()));
  }

  @Test
  void rtpAndHomesHaveSeparateCooldowns() {
    rtp();
    assertThat(wallets.balanceOf(new AccountId.Player(alice.getUniqueId()))).isEqualTo(1975);
    flow.start(Ticket.self(alice, TeleportKind.HOME, Destination.fixed(landing(), "home")));
    harness.until(() -> !flow.isBusy(alice.getUniqueId()));
    assertThat(wallets.balanceOf(new AccountId.Player(alice.getUniqueId()))).isEqualTo(1940);
    rtp();
    assertThat(messages(alice)).anyMatch(line -> line.contains("You can teleport again"));
    assertThat(wallets.balanceOf(new AccountId.Player(alice.getUniqueId()))).isEqualTo(1940);
  }

  @Test
  void aPlayerWhoCannotAffordATripLearnsHowToEarnCrystals() {
    var bob = harness.server.addPlayer("Bob");
    bob.setOp(false);
    messages(bob);

    flow.start(Ticket.self(bob, TeleportKind.HOME, Destination.fixed(landing(), "home")));
    harness.until(() -> !flow.isBusy(bob.getUniqueId()));

    assertThat(messages(bob))
        .anyMatch(line -> line.contains("This teleport costs 25 crystals; you have 0."))
        .anyMatch(line -> line.contains("Earn crystals from Anna's daily reward"));
  }

  @Test
  void sevenDayFreeRtpKeepsItsOwnCooldownAndExpiresExactlyAtTheBoundary() {
    firstSeen = harness.clock.instant();
    for (var i = 0; i < 5; i++) {
      rtp();
      if (i < 4) harness.clock.advance(Duration.ofMinutes(1));
    }
    var status = flow.status(alice).join();
    assertThat(wallets.balanceOf(new AccountId.Player(alice.getUniqueId()))).isEqualTo(2000);
    assertThat(status.history().paidArrivals()).isEmpty();
    assertThat(Duration.between(harness.clock.instant(), status.history().until(TeleportKind.RTP)))
        .isEqualTo(Duration.ofMinutes(1));
    harness.clock.advance(
        Duration.between(harness.clock.instant(), firstSeen.plus(Duration.ofDays(7))));
    assertThat(flow.status(alice).join().quote(TeleportKind.RTP).cost()).isEqualTo(25);
  }

  @Test
  void bothTpaDirectionsChargeAndCountOnlyTheRequester() {
    var bob = harness.server.addPlayer("Bob");
    bob.setOp(false);
    wallets.deposit(new AccountId.Player(bob.getUniqueId()), 500);
    bob.teleport(landing());
    flow.start(new Ticket(alice, alice, TeleportKind.TPA, Destination.player(bob)));
    harness.until(() -> !flow.isBusy(alice.getUniqueId()));
    assertThat(payments.history(alice.getUniqueId()).join().until(TeleportKind.TPA))
        .isAfter(harness.clock.instant());
    assertThat(payments.history(bob.getUniqueId()).join().cooldownUntil()).isEmpty();
    harness.clock.advance(Duration.ofMinutes(1));
    flow.start(new Ticket(bob, alice, TeleportKind.TPA, Destination.player(alice)));
    harness.until(() -> !flow.isBusy(alice.getUniqueId()));
    assertThat(payments.history(bob.getUniqueId()).join().cooldownUntil()).isEmpty();
    assertThat(wallets.balanceOf(new AccountId.Player(alice.getUniqueId()))).isEqualTo(1940);
    assertThat(wallets.balanceOf(new AccountId.Player(bob.getUniqueId()))).isEqualTo(500);
    assertThat(flow.status(alice).join().quote(TeleportKind.HOME).cost()).isEqualTo(45);
    assertThat(flow.status(bob).join().quote(TeleportKind.HOME).cost()).isEqualTo(25);
  }

  @Test
  void statusQueriesDoNotSpendOrRecordUsage() {
    var before = payments.history(alice.getUniqueId()).join();
    var status = flow.status(alice).join();
    assertThat(status.quote(TeleportKind.RTP).cost()).isEqualTo(25);
    assertThat(payments.history(alice.getUniqueId()).join()).isEqualTo(before);
    assertThat(wallets.receipts()).isEmpty();
  }

  @Test
  void statusWorksWhenTheQolModuleDidNotInstallRtp() {
    flow = buildWithoutRtp();

    var status = flow.status(alice).join();

    assertThat(status.quote(TeleportKind.RTP).cost()).isEqualTo(25);
    assertThat(status.rtpFreeUntil()).isEqualTo(Instant.EPOCH);
  }

  @Test
  void failedPreparationAndCancelledWarmupConsumeNothingAndReleaseResources() {
    flow.travel(
        alice,
        TeleportKind.RTP,
        "wilderness",
        () ->
            CompletableFuture.completedFuture(Result.err(Component.text("No safe destination."))));
    harness.until(() -> !flow.isBusy(alice.getUniqueId()));
    var released = new AtomicInteger();
    flow.travel(
        alice,
        TeleportKind.RTP,
        "wilderness",
        () ->
            CompletableFuture.completedFuture(
                Result.ok(
                    new TeleportTravel.Landing(landing(), released::incrementAndGet, () -> {}))));
    var seen = new ArrayList<String>();
    harness.until(() -> {
      seen.addAll(messages(alice));
      return seen.stream().anyMatch(line -> line.contains("Don't move"));
    });
    flow.damaged(alice);
    assertThat(flow.isBusy(alice.getUniqueId())).isFalse();
    assertThat(released.get()).isEqualTo(1);
    assertThat(payments.history(alice.getUniqueId()).join().cooldownUntil()).isEmpty();
    assertThat(wallets.receipts()).isEmpty();
  }

  @Test
  void wildernessSearchReservationBlocksOtherCommandsAndLateResultsReleaseTheirChunk() {
    var pending = new CompletableFuture<Result<TeleportTravel.Landing, Component>>();
    var preparing = new AtomicInteger();
    flow.travel(
        alice,
        TeleportKind.RTP,
        "wilderness",
        () -> {
          preparing.incrementAndGet();
          return pending;
        });
    harness.until(() -> preparing.get() == 1);
    flow.start(Ticket.self(alice, TeleportKind.HOME, Destination.fixed(landing(), "home")));
    assertThat(messages(alice)).anyMatch(line -> line.contains("already under way"));
    flow.left(alice.getUniqueId());
    var released = new AtomicInteger();
    pending.complete(
        Result.ok(new TeleportTravel.Landing(landing(), released::incrementAndGet, () -> {})));
    harness.until(() -> released.get() == 1);
    assertThat(payments.history(alice.getUniqueId()).join().cooldownUntil()).isEmpty();
  }

  @Test
  void legacyRefundFailureKeepsAllTravelUnavailable() {
    var gate = new CompletableFuture<Void>();
    flow = build(gate);
    flow.start(Ticket.self(alice, TeleportKind.HOME, Destination.fixed(landing(), "home")));
    assertThat(flow.isBusy(alice.getUniqueId())).isTrue();
    gate.completeExceptionally(new IllegalStateException("legacy refund unavailable"));
    harness.until(() -> !flow.isBusy(alice.getUniqueId()));
    assertThat(wallets.receipts()).isEmpty();
    assertThat(payments.history(alice.getUniqueId()).join().cooldownUntil()).isEmpty();
  }

  @Test
  void standingAtNewcomerSpawnSkipsTeleportWarmup() {
    var newcomerPlaza =
        new com.shepherdjerred.thestorm.essentials.domain.place.Position(
            alice.getWorld().getName(), 6.5, 73, 118.5, 0, 0);
    var plazaFlow =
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
                new com.shepherdjerred.thestorm.essentials.domain.place.Position(
                    "unused", 0, 64, 0, 0, 0),
                newcomerPlaza,
                new com.shepherdjerred.thestorm.core.players.VisitPasses(),
                new com.shepherdjerred.thestorm.core.world.TravelIntents(
                    java.time.InstantSource.system()),
                new com.shepherdjerred.thestorm.economy.app.EarningTips(
                    java.time.InstantSource.system())),
            Duration.ofSeconds(3),
            (player, target) -> CompletableFuture.completedFuture(player.teleport(target)));
    plazaFlow.configureRtp(
        player -> CompletableFuture.completedFuture(firstSeen),
        CompletableFuture.completedFuture(null));
    alice.teleport(new Location(alice.getWorld(), 6.5, 73, 118.5));
    messages(alice);

    plazaFlow.travel(
        alice,
        TeleportKind.RTP,
        "wilderness",
        () ->
            CompletableFuture.completedFuture(
                Result.ok(new TeleportTravel.Landing(landing(), () -> {}, () -> {}))));
    harness.until(() -> !plazaFlow.isBusy(alice.getUniqueId()));

    var seen = messages(alice);
    assertThat(seen).noneMatch(line -> line.contains("Don't move"));
    assertThat(seen).anyMatch(line -> line.contains("Teleported"));
  }

  @Test
  void leavingSpawnIsFreeButGoingToSpawnStillCosts() {
    var spawn =
        new com.shepherdjerred.thestorm.essentials.domain.place.Position(
            alice.getWorld().getName(), 0, 64, 0, 0, 0);
    var spawnFlow =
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
                spawn,
                new com.shepherdjerred.thestorm.essentials.domain.place.Position(
                    "unused", 0, 64, 0, 0, 0),
                new com.shepherdjerred.thestorm.core.players.VisitPasses(),
                new com.shepherdjerred.thestorm.core.world.TravelIntents(
                    java.time.InstantSource.system()),
                new com.shepherdjerred.thestorm.economy.app.EarningTips(
                    java.time.InstantSource.system())),
            Duration.ofSeconds(3),
            (player, target) -> CompletableFuture.completedFuture(player.teleport(target)));
    spawnFlow.configureRtp(
        player -> CompletableFuture.completedFuture(firstSeen),
        CompletableFuture.completedFuture(null));
    alice.teleport(new Location(alice.getWorld(), 0, 64, 0));

    var status = spawnFlow.status(alice).join();
    assertThat(status.quote(TeleportKind.HOME).cost()).isZero();
    assertThat(status.quote(TeleportKind.TPA).cost()).isZero();
    assertThat(status.quote(TeleportKind.BACK).cost()).isZero();
    assertThat(status.quote(TeleportKind.WARP).cost()).isZero();
    assertThat(status.quote(TeleportKind.SPAWN).cost()).isEqualTo(10);

    spawnFlow.start(Ticket.self(alice, TeleportKind.HOME, Destination.fixed(landing(), "home")));
    harness.until(() -> !spawnFlow.isBusy(alice.getUniqueId()));

    assertThat(wallets.balanceOf(new AccountId.Player(alice.getUniqueId()))).isEqualTo(2000);
    assertThat(alice.getLocation().getX()).isEqualTo(10.5);
    var history = payments.history(alice.getUniqueId()).join();
    assertThat(history.paidArrivals()).isEmpty();
    assertThat(history.until(TeleportKind.HOME)).isAfter(harness.clock.instant());
    // Once Alice is away from spawn, the next trip out is paid again.
    alice.teleport(new Location(alice.getWorld(), 100.5, 64, 100.5));
    assertThat(spawnFlow.status(alice).join().quote(TeleportKind.HOME).cost()).isEqualTo(25);
  }

  private static com.shepherdjerred.thestorm.core.world.SpawnArrivals nowhere() {
    return new com.shepherdjerred.thestorm.core.world.SpawnArrivals() {
      @Override
      public int radius() {
        return 32;
      }

      @Override
      public boolean contains(org.bukkit.Location location) {
        return false;
      }
    };
  }
}
