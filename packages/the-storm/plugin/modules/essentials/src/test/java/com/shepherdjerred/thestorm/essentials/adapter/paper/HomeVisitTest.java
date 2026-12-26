package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.shepherdjerred.thestorm.essentials.testing.PaperHarness.messages;
import static java.util.concurrent.CompletableFuture.completedFuture;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.VisitPasses;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.HarmTarget;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.SpawnArrivals;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqBackStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqTeleportAttemptStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqTeleportUsageStore;
import com.shepherdjerred.thestorm.essentials.app.GuardRegistry;
import com.shepherdjerred.thestorm.essentials.app.TeleportPayments;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPrice;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPricer;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPrices;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPricing;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportRamp;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Path;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * A visit to a friend's shared home lands on closed land like an accepted tpa, is paid at the home
 * price by the visitor, is re-checked while it runs, and gives the visit pass back if the move does
 * not happen.
 */
final class HomeVisitTest {

  @TempDir Path directory;
  PaperHarness harness;

  private final FakeWallets wallets = new FakeWallets();
  private final VisitPasses visits = new VisitPasses();
  private final AtomicBoolean friends = new AtomicBoolean(true);
  private final AtomicBoolean shared = new AtomicBoolean(true);
  private final AtomicBoolean armed = new AtomicBoolean();
  private final AtomicInteger moves = new AtomicInteger();
  private PlayerMock alice;
  private PlayerMock bob;
  private TeleportFlow flow;
  private TeleportFlow.Arrival arrival = landing(true);

  @AfterEach
  void stop() {
    harness.close();
  }

  @BeforeEach
  void start() {
    harness = PaperHarness.start(directory, wallets);
    alice = harness.server.addPlayer("Alice");
    bob = harness.server.addPlayer("Bob");
    wallets.deposit(new AccountId.Player(alice.getUniqueId()), 100);
    messages(alice);
    var plugin = harness.server.getPluginManager().getPlugin("TheStorm");
    var runtime =
        new PaperRuntime(
            harness.server,
            new PaperScheduler(plugin),
            harness.clock,
            plugin.getComponentLogger(),
            com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled());
    var price = new TeleportPrice(25, Duration.ZERO);
    var pricing =
        new TeleportPricing(
            new TeleportPrices(price, price, price, price, price, price),
            Duration.ofDays(7),
            new TeleportRamp(Duration.ofMinutes(20), 10, 50));
    var payments =
        new TeleportPayments(
            new TeleportPricer(pricing),
            new TeleportPayments.Stores(
                new JooqTeleportUsageStore(harness.database),
                new JooqTeleportAttemptStore(harness.database)),
            wallets,
            harness.clock);
    var unused = new Position("unused", 0, 64, 0, 0, 0);
    flow =
        new TeleportFlow(
            runtime,
            new TeleportFlow.Services(
                payments,
                new GuardRegistry(),
                closedLand(),
                new BackRecorder(runtime, new JooqBackStore(harness.database), 5, harness.sealed),
                harness.sealed,
                harness.exits,
                nowhere(),
                unused,
                unused,
                visits,
                new com.shepherdjerred.thestorm.core.world.TravelIntents(
                    java.time.InstantSource.system()),
                new com.shepherdjerred.thestorm.economy.app.EarningTips(
                    java.time.InstantSource.system())),
            Duration.ZERO,
            (player, destination) -> arrival.move(player, destination));
  }

  private TeleportFlow.Arrival landing(boolean succeeds) {
    return (player, destination) -> {
      armed.set(visits.consumePluginTeleport(player.getUniqueId()));
      moves.incrementAndGet();
      return completedFuture(succeeds);
    };
  }

  private void visit() {
    flow.start(
        Ticket.visiting(
            alice,
            Destination.fixed(bob.getLocation(), "Bob's home base"),
            new HomeVisit(friends::get, () -> completedFuture(shared.get()))));
  }

  private long balance() {
    return wallets.balanceOf(new AccountId.Player(alice.getUniqueId()));
  }

  @Test
  void aVisitLandsWhereAHomeIsRefusedAndTheVisitorPaysTheHomePrice() {
    visit();
    harness.until(() -> moves.get() == 1);

    assertThat(armed).isTrue();
    assertThat(visits.consumePluginTeleport(alice.getUniqueId())).isFalse();
    harness.until(() -> balance() == 75 && !flow.isBusy(alice.getUniqueId()));
    assertThat(wallets.balanceOf(new AccountId.Player(bob.getUniqueId()))).isZero();
  }

  @Test
  void anOrdinaryHomeStillCannotEnterClosedLand() {
    flow.start(
        Ticket.self(
            alice, TeleportKind.HOME, Destination.fixed(bob.getLocation(), "Bob's home base")));

    assertThat(messages(alice)).anyMatch(message -> message.contains("this land is closed"));
    assertThat(moves).hasValue(0);
    assertThat(balance()).isEqualTo(100);
  }

  @Test
  void aVisitThatDoesNotHappenRefundsTheVisitorAndSpendsThePass() {
    arrival = landing(false);

    visit();
    harness.until(() -> moves.get() == 1);
    harness.until(() -> balance() == 100 && !flow.isBusy(alice.getUniqueId()));

    assertThat(armed).isTrue();
    assertThat(visits.consumePluginTeleport(alice.getUniqueId())).isFalse();
  }

  @Test
  void aVisitThatThrowsRefundsTheVisitorAndSpendsThePass() {
    var attempts = new AtomicInteger();
    arrival =
        (player, destination) -> {
          attempts.incrementAndGet();
          throw new IllegalStateException("the move blew up");
        };

    visit();
    harness.until(() -> attempts.get() == 1);
    harness.until(() -> balance() == 100 && !flow.isBusy(alice.getUniqueId()));

    assertThat(visits.consumePluginTeleport(alice.getUniqueId())).isFalse();
  }

  @Test
  void aVisitIsRefusedWhenTheFriendshipEndsBeforeTheMove() {
    friends.set(false);

    visit();

    assertThat(messages(alice)).anyMatch(message -> message.contains("no longer shared with you"));
    assertThat(moves).hasValue(0);
    assertThat(balance()).isEqualTo(100);
    assertThat(visits.consumePluginTeleport(alice.getUniqueId())).isFalse();
    assertThat(flow.isBusy(alice.getUniqueId())).isFalse();
  }

  @Test
  void aVisitIsCancelledWithoutChargeWhenTheOwnerUnsharesTheHome() {
    shared.set(false);

    visit();
    harness.awaitMessage(alice, "no longer shared");
    harness.until(() -> !flow.isBusy(alice.getUniqueId()));

    assertThat(moves).hasValue(0);
    assertThat(balance()).isEqualTo(100);
    assertThat(visits.consumePluginTeleport(alice.getUniqueId())).isFalse();
  }

  @Test
  void unsharingAfterChargeCancelsTheVisitAndRefunds() {
    var checks = new AtomicInteger();
    var finalCheck = new CompletableFuture<Boolean>();
    flow.start(
        Ticket.visiting(
            alice,
            Destination.fixed(bob.getLocation(), "Bob's home base"),
            new HomeVisit(
                friends::get,
                () -> checks.incrementAndGet() == 1 ? completedFuture(true) : finalCheck)));

    harness.until(() -> checks.get() == 2 && balance() == 75);
    finalCheck.complete(false);
    harness.until(() -> balance() == 100 && !flow.isBusy(alice.getUniqueId()));

    assertThat(moves).hasValue(0);
    assertThat(visits.consumePluginTeleport(alice.getUniqueId())).isFalse();
  }

  @Test
  void failedFinalShareCheckRefundsTheVisit() {
    var checks = new AtomicInteger();
    var finalCheck = new CompletableFuture<Boolean>();
    flow.start(
        Ticket.visiting(
            alice,
            Destination.fixed(bob.getLocation(), "Bob's home base"),
            new HomeVisit(
                friends::get,
                () -> checks.incrementAndGet() == 1 ? completedFuture(true) : finalCheck)));

    harness.until(() -> checks.get() == 2 && balance() == 75);
    finalCheck.completeExceptionally(new IllegalStateException("storage unavailable"));
    harness.until(() -> balance() == 100 && !flow.isBusy(alice.getUniqueId()));

    assertThat(moves).hasValue(0);
    assertThat(visits.consumePluginTeleport(alice.getUniqueId())).isFalse();
  }

  private static Protection closedLand() {
    return new Protection() {
      @Override
      public Decision check(UUID player, ProtectedAction action, Location location) {
        if (action == ProtectedAction.TELEPORT_INTO) {
          return new Decision.Denied(Component.text("this land is closed."));
        }
        return Decision.allowed();
      }

      @Override
      public Decision checkHarm(
          UUID attacker, Location attackerAt, HarmTarget target, Location victimAt) {
        return Decision.allowed();
      }

      @Override
      public boolean sameLand(Location a, Location b) {
        return true;
      }

      @Override
      public boolean isPreserved(Location location) {
        return false;
      }
    };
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
