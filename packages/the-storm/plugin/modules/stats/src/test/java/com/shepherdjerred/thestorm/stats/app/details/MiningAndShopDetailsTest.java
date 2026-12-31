package com.shepherdjerred.thestorm.stats.app.details;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.reset.app.PendingResets;
import com.shepherdjerred.thestorm.shops.adapter.db.JooqShopStatsRead;
import com.shepherdjerred.thestorm.shops.adapter.db.JooqShopStore;
import com.shepherdjerred.thestorm.shops.domain.price.ShopPrices;
import com.shepherdjerred.thestorm.shops.domain.shop.BlockPos;
import com.shepherdjerred.thestorm.shops.domain.shop.ItemFingerprint;
import com.shepherdjerred.thestorm.shops.domain.shop.ShopOwner;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.VanillaPlayerData;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class MiningAndShopDetailsTest {
  private static final UUID ALICE = new UUID(0x4000L, 1);
  private static final UUID BOB = new UUID(0x4000L, 2);
  private static final UUID TOWN = new UUID(0x4000L, 3);
  private static final UUID WORLD = new UUID(0x4000L, 4);
  private static final Instant NOW = Instant.parse("2026-12-31T12:00:00Z");
  private static final ItemFingerprint DIAMOND =
      new ItemFingerprint("diamond", "ZGlhbW9uZA==", false);
  private static final ItemFingerprint ENCHANTED =
      new ItemFingerprint("iron_pickaxe", "ZW5jaGFudGVk", true);

  @TempDir Path directory;
  private final VanillaPlayerData saved = mock(VanillaPlayerData.class);
  private final PendingResets resets = new PendingResets();
  private StormDatabase database;
  private JooqShopStore store;
  private Set<Long> closed = Set.of();

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("shops.db"));
    database.migrate("shops", JooqShopStore.class.getClassLoader());
    store = new JooqShopStore(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void aPlayerWhoseResetIsUnfinishedOrWhoMinedNothingIsLeftOut() {
    when(saved.readMining())
        .thenReturn(
            CompletableFuture.completedFuture(
                List.of(
                    new VanillaPlayerData.SavedMining(ALICE, NOW, Map.of("stone", 40L)),
                    new VanillaPlayerData.SavedMining(BOB, NOW, Map.of("stone", 7L)),
                    new VanillaPlayerData.SavedMining(TOWN, NOW, Map.of()))));

    // Markers not loaded yet: nobody is known to be safe.
    assertThat(mining()).isEmpty();

    resets.load(Set.of(BOB));
    assertThat(mining())
        .extracting(DetailStream.Row::value)
        .isEqualTo(
            List.of(
                new DetailsWire.Mining(ALICE.toString(), NOW.toString(), Map.of("stone", 40L))));

    resets.finish(BOB);
    assertThat(mining()).hasSize(2);
  }

  @Test
  void listsNamedOwnersTownsAndTheServerButNoImportedClosedOrUnnamedShop() {
    save(chest(1, new ShopOwner.Player(ALICE, "OldName"), DIAMOND));
    save(chest(2, new ShopOwner.Player(BOB, "Unknown"), DIAMOND));
    save(chest(3, new ShopOwner.Town(TOWN, "Exampleton"), ENCHANTED));
    save(admin(4));
    save(admin(5));
    store
        .importHistorical(
            "synthetic-old-shop", chest(6, new ShopOwner.Player(ALICE, "OldName"), DIAMOND))
        .join();
    closed = Set.of(5L);

    assertThat(listings())
        .containsExactly(
            listing(1, new DetailsWire.ShopOwner("player", ALICE.toString(), "Alice"), DIAMOND),
            listing(3, new DetailsWire.ShopOwner("town", null, "Exampleton"), ENCHANTED),
            listing(4, new DetailsWire.ShopOwner("admin", null, "Server"), DIAMOND));
  }

  @Test
  void noShopsStillSendsAnEmptySet() {
    assertThat(listings()).isEmpty();
  }

  private MiningAndShopDetails details() {
    return new MiningAndShopDetails(
        new MiningAndShopDetails.Sources(
            saved,
            Optional.of(resets),
            Optional.of(
                new JooqShopStatsRead(database, () -> CompletableFuture.completedFuture(closed))),
            () -> CompletableFuture.completedFuture(Map.of(ALICE, "Alice"))));
  }

  private List<? extends DetailStream.Row<?>> mining() {
    return details().streams().getFirst().read().get().join();
  }

  private List<DetailsWire.ShopListing> listings() {
    var rows = details().streams().getLast().read().get().join();
    assertThat(rows).hasSize(1);
    return ((DetailsWire.ShopListings) rows.getFirst().value()).listings();
  }

  private void save(SignShop shop) {
    store.saveShop(shop).join();
  }

  private static SignShop chest(int id, ShopOwner owner, ItemFingerprint item) {
    return new SignShop(
        id,
        new BlockPos(WORLD, id, 65, 0),
        Optional.of(new BlockPos(WORLD, id, 64, 0)),
        owner,
        16,
        ShopPrices.both(50, 40),
        Optional.of(item),
        NOW);
  }

  private static SignShop admin(int id) {
    return new SignShop(
        id,
        new BlockPos(WORLD, id, 65, 0),
        Optional.empty(),
        new ShopOwner.Admin(),
        16,
        ShopPrices.both(50, 40),
        Optional.of(DIAMOND),
        NOW);
  }

  private static DetailsWire.ShopListing listing(
      long id, DetailsWire.ShopOwner owner, ItemFingerprint item) {
    return new DetailsWire.ShopListing(
        id,
        owner,
        new DetailsWire.ShopItem(item.material(), item.special(), 16),
        new DetailsWire.ShopOffer(50L, 40L, null));
  }
}
