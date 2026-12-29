package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.shepherdjerred.thestorm.essentials.testing.PaperHarness.messages;
import static java.util.concurrent.CompletableFuture.completedFuture;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Exercises a successful arrival through the paid TPA flow without MockBukkit's missing move. */
final class TeleportFlowArrivalTest {

  @TempDir Path directory;
  @Nullable PaperHarness harness;

  @AfterEach
  void stop() {
    if (harness != null) {
      harness.close();
    }
  }

  @Test
  void acceptingPlayerHearsCompletionAfterPaidArrivalIsConfirmed() {
    var wallets = new FakeWallets();
    harness = PaperHarness.start(directory, wallets);
    var alice = harness.server.addPlayer("Alice");
    var bob = harness.server.addPlayer("Bob");
    wallets.deposit(new AccountId.Player(alice.getUniqueId()), 100);
    messages(alice);
    messages(bob);
    var runtime = TravelTestSupport.runtime(harness);
    var payments =
        TravelTestSupport.payments(
            harness, wallets, TravelTestSupport.flatPricing(25, Duration.ZERO));
    var flow =
        new TeleportFlow(
            runtime,
            TravelTestSupport.openServices(runtime, harness, payments, nowhere()),
            Duration.ZERO,
            (player, destination) -> completedFuture(true));

    flow.start(Ticket.accepted(alice, alice, Destination.player(bob), bob));

    var observed = new ArrayList<String>();
    harness.until(() -> {
      observed.addAll(messages(bob));
      return observed.stream().anyMatch(message -> message.contains("request completed"));
    });
    assertThat(observed).anyMatch(message -> message.contains("request completed"));
    assertThat(wallets.balanceOf(new AccountId.Player(alice.getUniqueId()))).isEqualTo(75);
    assertThat(flow.isBusy(alice.getUniqueId())).isFalse();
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
