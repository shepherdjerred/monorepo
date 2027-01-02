package com.shepherdjerred.thestorm.shops.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.players.RecordedNames.RecordedName;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead.MarketItemRow;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead.MarketPulse;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead.MerchantRow;
import com.shepherdjerred.thestorm.shops.domain.price.ShopCurrency;
import com.shepherdjerred.thestorm.shops.domain.price.ShopPrices;
import com.shepherdjerred.thestorm.shops.domain.shop.BlockPos;
import com.shepherdjerred.thestorm.shops.domain.shop.ItemFingerprint;
import com.shepherdjerred.thestorm.shops.domain.shop.ShopOwner;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import com.shepherdjerred.thestorm.shops.domain.trade.Direction;
import com.shepherdjerred.thestorm.shops.domain.trade.TradeRecord;
import com.shepherdjerred.thestorm.shops.domain.trade.TradeSite;
import java.nio.file.Path;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqShopStatsReadTest {

  private static final Instant NOW = Instant.parse("2026-10-05T12:00:00Z");
  private static final UUID WORLD = new UUID(9, 9);
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID CAROL = new UUID(0, 3);
  private static final UUID TOWN = new UUID(1, 1);
  private static final ItemFingerprint DIAMOND =
      new ItemFingerprint("diamond", "ZGlhbW9uZA==", false);

  @TempDir Path directory;

  private StormDatabase database;
  private final Set<Long> closed = new HashSet<>();
  private JooqShopStore store;
  private JooqShopStatsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("shops-stats.db"));
    database.migrate("shops", JooqShopStatsReadTest.class.getClassLoader());
    store = new JooqShopStore(database);
    stats = new JooqShopStatsRead(database, () -> CompletableFuture.completedFuture(closed));
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }

  private static SignShop chestShop(long id, int x, ShopOwner owner) {
    return new SignShop(
        id,
        new BlockPos(WORLD, x, 65, 0),
        Optional.of(new BlockPos(WORLD, x, 64, 0)),
        owner,
        16,
        ShopPrices.both(50, 40),
        Optional.of(DIAMOND),
        NOW);
  }

  private static SignShop adminShop(long id, int x) {
    return new SignShop(
        id,
        new BlockPos(WORLD, x, 65, 10),
        Optional.empty(),
        new ShopOwner.Admin(),
        1,
        ShopPrices.sellOnly(10),
        Optional.empty(),
        NOW);
  }

  @Test
  void emptyDatabaseReturnsZeroCountsAndEmptyPulse() throws Exception {
    assertThat(await(stats.ownerShopCount(ALICE))).isZero();
    assertThat(await(stats.marketPulse(NOW.minusSeconds(86_400), 1, 10, 10)))
        .isEqualTo(new MarketPulse(1, 0, 0, 0L, List.of(), List.of()));
  }

  @Test
  void ownerShopCountCountsOnlyPlayerChestShopsForThatOwner() throws Exception {
    await(store.saveShop(chestShop(1, 1, new ShopOwner.Player(ALICE, "Alice"))));
    await(store.saveShop(chestShop(2, 2, new ShopOwner.Player(ALICE, "Alice"))));
    await(store.saveShop(chestShop(3, 3, new ShopOwner.Player(BOB, "Bob"))));
    await(store.saveShop(chestShop(4, 4, new ShopOwner.Town(TOWN, "Riverdale"))));
    await(store.saveShop(adminShop(5, 5)));

    assertThat(await(stats.ownerShopCount(ALICE))).isEqualTo(2);
    assertThat(await(stats.ownerShopCount(BOB))).isEqualTo(1);
    assertThat(await(stats.ownerShopCount(TOWN))).isZero();
    assertThat(await(stats.ownerShopCount(CAROL))).isZero();
  }

  @Test
  void importedShopsAreNotCurrentShopsButTheirTradesStillCount() throws Exception {
    var imported = chestShop(1, 1, new ShopOwner.Player(ALICE, "Alice"));
    await(store.importHistorical("synthetic-old-shop", imported));
    await(store.saveShop(chestShop(2, 2, new ShopOwner.Player(ALICE, "Alice"))));
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Chest(1, ALICE), BOB, "Bob", Direction.BUY, "diamond", 1, 50, NOW),
            true));

    var pulse = await(stats.marketPulse(NOW.minusSeconds(86_400), 1, 10, 10));

    assertThat(pulse.activeChestShops()).isEqualTo(1);
    assertThat(pulse.totalTrades()).isEqualTo(1);
    assertThat(pulse.topMerchants()).containsExactly(new MerchantRow(ALICE, 1, 1, 50L));
    assertThat(await(stats.currentShopCount(ALICE))).isEqualTo(1);
    // In-game advancements still see every shop the player owns.
    assertThat(await(stats.ownerShopCount(ALICE))).isEqualTo(2);
    assertThat(await(stats.recordedNames()))
        .containsExactly(new RecordedName(ALICE, "Alice", null));
  }

  @Test
  void progressionCountsOnlyPlayerOwnedNonSelfTrades() throws Exception {
    await(store.saveShop(chestShop(1, 1, new ShopOwner.Player(ALICE, "Alice"))));
    await(store.saveShop(chestShop(2, 2, new ShopOwner.Town(TOWN, "Town"))));
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Chest(1, ALICE), BOB, "Bob", Direction.BUY, "diamond", 1, 50, NOW),
            true));
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Chest(1, ALICE), BOB, "Bob", Direction.SELL, "iron", 1, 50, NOW),
            true));
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Chest(1, ALICE),
                ALICE,
                "Alice",
                Direction.BUY,
                "diamond",
                1,
                50,
                NOW),
            true));
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Chest(2, TOWN, TradeSite.OwnerKind.TOWN),
                BOB,
                "Bob",
                Direction.BUY,
                "diamond",
                1,
                50,
                NOW),
            true));

    var customer = await(stats.progress(BOB));
    assertThat(customer.customerTrades()).isEqualTo(2);
    assertThat(customer.bought()).isTrue();
    assertThat(customer.sold()).isTrue();
    assertThat(customer.partners()).isEqualTo(1);
    assertThat(customer.materials()).isEqualTo(2);
    assertThat(await(stats.progress(ALICE)).merchantTrades()).isEqualTo(2);
  }

  @Test
  void marketPulseAggregatesRecentTradesTopItemsAndTopMerchants() throws Exception {
    await(store.saveShop(chestShop(1, 1, new ShopOwner.Player(ALICE, "Alice"))));
    await(store.saveShop(chestShop(2, 2, new ShopOwner.Player(ALICE, "Alice"))));
    await(store.saveShop(chestShop(3, 3, new ShopOwner.Player(BOB, "Bob"))));
    await(store.saveShop(adminShop(4, 4)));

    var since = NOW.minusSeconds(7 * 86_400L);
    // Excluded older trade
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Chest(1, ALICE),
                CAROL,
                "Carol",
                Direction.BUY,
                "diamond",
                10,
                999,
                since.minusSeconds(1)),
            true));
    // Included trades
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Chest(1, ALICE),
                CAROL,
                "Carol",
                Direction.BUY,
                "diamond",
                4,
                200,
                NOW),
            true));
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Chest(2, ALICE),
                CAROL,
                "Carol",
                Direction.SELL,
                "diamond",
                2,
                100,
                NOW),
            true));
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Chest(3, BOB), CAROL, "Carol", Direction.BUY, "emerald", 8, 400, NOW),
            true));
    await(
        store.recordTrade(
            new TradeRecord(
                new TradeSite.Catalog("baker", ShopCurrency.CRYSTALS),
                CAROL,
                "Carol",
                Direction.BUY,
                "bread",
                16,
                50,
                NOW),
            true));

    var pulse = await(stats.marketPulse(since, 7, 2, 10));

    assertThat(pulse.windowDays()).isEqualTo(7);
    assertThat(pulse.activeChestShops()).isEqualTo(3);
    assertThat(pulse.totalTrades()).isEqualTo(4);
    assertThat(pulse.totalVolume()).isEqualTo(750L);
    assertThat(pulse.topItems())
        .containsExactly(
            new MarketItemRow("emerald", 1, 8L, 400L, 400L, 1, 0),
            new MarketItemRow("diamond", 2, 6L, 300L, 150L, 1, 1));
    assertThat(pulse.topMerchants())
        .containsExactly(new MerchantRow(BOB, 1, 1, 400L), new MerchantRow(ALICE, 2, 2, 300L));
  }

  @Test
  void recordedNamesListEachPlayerOwnerOnceAndNoTowns() throws Exception {
    await(store.saveShop(chestShop(1, 1, new ShopOwner.Player(ALICE, "Alice"))));
    await(store.saveShop(chestShop(2, 2, new ShopOwner.Player(ALICE, "Alice"))));
    await(store.saveShop(chestShop(3, 3, new ShopOwner.Player(BOB, " "))));
    await(store.saveShop(chestShop(4, 4, new ShopOwner.Town(TOWN, "Riverdale"))));

    assertThat(await(stats.recordedNames()))
        .containsExactlyInAnyOrder(
            new RecordedName(ALICE, "Alice", null), new RecordedName(BOB, " ", null));
  }
}
