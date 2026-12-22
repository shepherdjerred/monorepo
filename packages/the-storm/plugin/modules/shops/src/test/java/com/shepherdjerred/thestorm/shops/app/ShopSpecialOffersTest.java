package com.shepherdjerred.thestorm.shops.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.shops.domain.trade.Direction;
import com.shepherdjerred.thestorm.shops.domain.trade.TradeProblem;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.slf4j.helpers.NOPLogger;

final class ShopSpecialOffersTest {

  private static final AccountId ALICE = new AccountId.Player(new UUID(0, 1));
  private static final AccountId SERVER = new AccountId.Server();

  private ServerMock server;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void failedDigitalGrantRefundsCustomerInsteadOfCompletingTrade() throws Exception {
    var wallets = new FakeWallets();
    wallets.set(ALICE, 100);
    var engine =
        new TradeEngine(
            wallets,
            Runnable::run,
            new RefundJournal(
                new FakeStore(), InstantSource.fixed(Instant.EPOCH), NOPLogger.NOP_LOGGER));
    var holdings =
        ShopSpecialOffers.digitalHoldings(
            qty -> CompletableFuture.completedFuture(Optional.of("crystal transfer failed")));
    var deal =
        new Deal(
            Direction.BUY,
            50,
            Money.crystals(40),
            new Deal.Party(ALICE, holdings),
            new Deal.Party(SERVER, Holdings.UNLIMITED),
            "shop:winter-vigil:buy",
            "50 Crystals",
            0L,
            false);

    var outcome = engine.execute(deal).get();

    assertThat(outcome).isInstanceOf(TradeOutcome.Refunded.class);
    assertThat(((TradeOutcome.Refunded) outcome).problem())
        .isEqualTo(new TradeProblem.ShopClosed("crystal transfer failed"));
    assertThat(wallets.balanceOf(ALICE)).isEqualTo(100);
  }

  @Test
  void disconnectedSpecialOfferCustomerReportsZeroInventorySpace() {
    var player = server.addPlayer("Alice");
    var template = ItemStack.of(Material.AMETHYST_SHARD, 1);
    var holdings =
        ShopSpecialOffers.itemHoldings(
            player, template, qty -> ItemStack.of(Material.AMETHYST_SHARD, qty));

    assertThat(holdings.stockpile().space()).isGreaterThan(0);

    player.disconnect();

    assertThat(holdings.stockpile().space()).isZero();
  }
}
