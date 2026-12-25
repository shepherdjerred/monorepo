package com.shepherdjerred.thestorm.shops.adapter.paper;

import static java.util.stream.Collectors.toUnmodifiableSet;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.mojang.brigadier.CommandDispatcher;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.shops.adapter.content.CatalogDirectory;
import com.shepherdjerred.thestorm.shops.adapter.db.JooqShopStore;
import com.shepherdjerred.thestorm.shops.adapter.db.JooqTradeNoticeStore;
import com.shepherdjerred.thestorm.shops.app.ServerShops;
import com.shepherdjerred.thestorm.shops.app.ShopTexts;
import com.shepherdjerred.thestorm.shops.app.TradeNotices;
import com.shepherdjerred.thestorm.shops.domain.catalog.Catalog;
import com.shepherdjerred.thestorm.shops.domain.catalog.CatalogEntry;
import com.shepherdjerred.thestorm.shops.domain.shop.ShopLimits;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.command.CommandSourceStackMock;

/** The shipped catalogs against the game's item registry, the published port, and /shop. */
final class CatalogsAndCommandTest extends ShopsFixture {

  private static final Path SHIPPED = ShopsTestPlugin.OWNED.resolve("shops");

  @Test
  void theShippedCatalogsNameRealItemsAndNeverLoop() {
    var catalogs = CatalogDirectory.load(SHIPPED, ShopsPaper::isItem);

    assertThat(catalogs)
        .extracting(Catalog::id)
        .containsExactly(
            "baker",
            "blacksmith",
            "braxtons-exchange",
            "diamond-exchange",
            "florist",
            "harvest-moon",
            "heartstorm",
            "justys-supplies",
            "reynolds-supplies",
            "skyfire",
            "storm-curiosities",
            "stormnight",
            "thaw-festival",
            "travellers-outfitter",
            "winter-vigil");
  }

  @Test
  void theTradeGoodsBuyerBuysEmeraldsAndSellsNothing() {
    var exchange = shippedCatalog("braxtons-exchange");

    assertThat(exchange.entry("emerald"))
        .hasValueSatisfying(entry -> {
          assertThat(entry.sell()).hasValue(2L);
          assertThat(entry.dailyLimit()).hasValue(8);
        });
    assertThat(exchange.entry("emerald_block")).isEmpty();
    assertThat(exchange.entries()).allSatisfy(entry -> assertThat(entry.buy()).isEmpty());
  }

  @Test
  void onlyTheExchangeTradesDiamondsAndTheCombinedDailyNpcPayoutIsBounded() {
    var catalogs = CatalogDirectory.load(SHIPPED, ShopsPaper::isItem);
    assertThat(catalogs)
        .filteredOn(catalog -> catalog.entry("diamond").isPresent())
        .extracting(Catalog::id)
        .containsExactly("diamond-exchange");
    // Player shops aim for about 50 crystals, midway between the exchange's two prices.
    assertThat(shippedCatalog("diamond-exchange").entry("diamond"))
        .hasValueSatisfying(entry -> {
          assertThat(entry.sell()).hasValue(25L);
          assertThat(entry.buy()).hasValue(75L);
          assertThat(entry.dailyLimit()).hasValue(16);
        });
    var dailyPayout =
        catalogs.stream()
            .flatMap(catalog -> catalog.entries().stream())
            .filter(entry -> entry.sell().isPresent())
            .mapToLong(entry -> {
              assertThat(entry.dailyLimit()).as("%s", entry.itemKey()).isPresent();
              var tradesPerDay = entry.dailyLimit().orElseThrow() / entry.quantity();
              return tradesPerDay * entry.sell().orElseThrow();
            })
            .sum();

    assertThat(dailyPayout).isEqualTo(1358L);
  }

  @Test
  void npcShopsCannotTurnHayOrSugarCaneIntoProfitableSales() {
    var bakery = shippedCatalog("baker");
    var hay = shippedCatalog("travellers-outfitter").entry("hay_block").orElseThrow();
    var cane = shippedCatalog("justys-supplies").entry("sugar_cane").orElseThrow();

    assertUnprofitableConversion(hay, 9, bakery.entry("wheat").orElseThrow());
    assertUnprofitableConversion(cane, 1, bakery.entry("sugar").orElseThrow());
  }

  private static Catalog shippedCatalog(String id) {
    return CatalogDirectory.load(SHIPPED, ShopsPaper::isItem).stream()
        .filter(catalog -> catalog.id().equals(id))
        .findFirst()
        .orElseThrow();
  }

  private static void assertUnprofitableConversion(
      CatalogEntry input, int outputPerItem, CatalogEntry output) {
    var payout = input.quantity() * outputPerItem * output.sell().orElseThrow();
    var cost = output.quantity() * input.buy().orElseThrow();

    assertThat(payout).as("%s to %s", input.itemKey(), output.itemKey()).isLessThan(cost);
  }

  @Test
  void aBrokenCatalogStopsTheModuleWithEveryProblem() throws Exception {
    var directory = Files.createDirectories(this.directory.resolve("broken"));
    Files.writeString(
        directory.resolve("baker.yml"),
        """
        id: bakery
        name: Bakery
        greeting: Hi
        currency: CRYSTALS
        availability: always
        entries:
          - item: unobtainium
            quantity: 1
            buy: 5
            sell: null
            dailyLimit: null
        """);
    Files.writeString(directory.resolve("florist.yml"), "id: florist\n");
    Files.writeString(directory.resolve("notes.txt"), "not a catalog");

    assertThatThrownBy(() -> CatalogDirectory.load(directory, ShopsPaper::isItem))
        .hasMessageContaining("florist.yml")
        .hasMessageContaining("name");

    Files.delete(directory.resolve("florist.yml"));
    assertThatThrownBy(() -> CatalogDirectory.load(directory, ShopsPaper::isItem))
        .hasMessageContaining("baker.yml must be named bakery.yml")
        .hasMessageContaining("unobtainium, which is not an item");
  }

  @Test
  void anEmptyOrMissingDirectoryIsAnError() throws Exception {
    var empty = Files.createDirectories(directory.resolve("empty"));

    assertThatThrownBy(() -> CatalogDirectory.load(empty, ShopsPaper::isItem))
        .hasMessageContaining("No catalogs");
    assertThatThrownBy(() -> CatalogDirectory.load(directory.resolve("nope"), ShopsPaper::isItem))
        .hasMessageContaining("could not be read");
  }

  @Test
  void theModulePublishesTheNpcShops() {
    var shops = plugin.services.require(ServerShops.class);

    assertThat(shops.has("baker")).isTrue();
    assertThat(shops.has("nowhere")).isFalse();
    assertThat(shops.catalogIds()).contains("reynolds-supplies", "braxtons-exchange");
    assertThatThrownBy(() -> shops.open(player("Bob", 0), "nowhere"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void anOutOfSeasonCatalogRefusesToOpenAndItsSeasonIsChecked() {
    var shops = plugin.services.require(ServerShops.class);
    var seasons = plugin.services.require(ActiveSeasons.class);
    var bob = player("Bob", 0);
    messages(bob);

    shops.open(bob, "vigil-market");

    assertThat(messages(bob))
        .containsExactly(
            "[Shop]: Vigil Market is closed. It opens only during the Winter Vigil event.");
    assertThatThrownBy(() ->
            seasons.register(
                new ActiveSeasons.Calendar() {
                  @Override
                  public Set<String> eventIds() {
                    return Set.of("heartstorm");
                  }

                  @Override
                  public boolean isActive(String eventId) {
                    return true;
                  }
                }))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("shops")
        .hasMessageContaining("winter_vigil");
  }

  @Test
  void shopShowsYourShopsAgainstYourLimit() {
    var alice = player("Alice", 2);
    shop(alice, chest(0), "", "1", "B 5", "coal");
    var bob = player("Bob", 0);
    messages(alice);

    assertThat(server.dispatchCommand(alice, "shop")).isTrue();
    assertThat(server.dispatchCommand(bob, "shop")).isTrue();

    assertThat(messages(alice))
        .containsExactly("[Shop]: You own 1 of the 10 chest shops Shopkeeper 2 allows.");
    assertThat(messages(bob))
        .containsExactly("[Shop]: You own 0 chest shops. Train as a Shopkeeper to open your own.");
  }

  @Test
  void onlyAdminsOpenRegularCatalogsByCommand() {
    var root = admin("Root");
    var bob = player("Bob", 0);

    server.dispatchCommand(root, "shop nowhere");
    server.dispatchCommand(bob, "shop baker");

    assertThat(messages(root))
        .singleElement()
        .asString()
        .startsWith("[Shop]: No shop called nowhere. Shops: baker, blacksmith,");
    assertThat(messages(bob)).containsExactly("[Shop]: No seasonal shop called baker is open.");
  }

  @Test
  void aPlayerCanOpenASeasonalCatalogByCommandOnlyWhileItIsActive() throws Exception {
    var bob = player("Bob", 0);
    assertThat(bob.hasPermission(ShopsPermissions.OPEN_CATALOG)).isFalse();
    var actual = (ReadyServerShops) plugin.services.require(ServerShops.class);
    var shops = new RecordingCatalogs(actual, new ArrayList<>());
    var dispatcher = catalogDispatcher(shops);
    var source = CommandSourceStackMock.from(bob);

    var seasons = plugin.services.require(ActiveSeasons.class);
    var eventIds =
        CatalogDirectory.load(directory.resolve("shops"), ShopsPaper::isItem).stream()
            .map(Catalog::season)
            .flatMap(Optional::stream)
            .collect(toUnmodifiableSet());
    var calendar =
        new ActiveSeasons.Calendar() {
          @Override
          public Set<String> eventIds() {
            return eventIds;
          }

          @Override
          public boolean isActive(String eventId) {
            return eventId.equals("winter_vigil");
          }
        };
    assertThat(dispatcher.execute("shop vigil-market", source)).isZero();
    assertThat(shops.opened()).isEmpty();

    seasons.register(calendar);
    assertThat(dispatcher.execute("shop vigil-market", source)).isEqualTo(1);
    assertThat(dispatcher.execute("shop baker", source)).isZero();

    seasons.unregister(calendar);
    assertThat(dispatcher.execute("shop vigil-market", source)).isZero();
    assertThat(shops.opened()).containsExactly("vigil-market");
  }

  private CommandDispatcher<CommandSourceStack> catalogDispatcher(RecordingCatalogs shops) {
    var registry = shops.delegate().registry();
    var database = plugin.context().database();
    var notices =
        new OwnerNoticesListener(
            server,
            new JooqShopStore(database),
            new Replies(
                server,
                Runnable::run,
                plugin.getComponentLogger(),
                new ShopTexts(plugin.services.require(MoneyFormatter.class))),
            new OwnerNoticesListener.Notices(
                new TradeNotices(new JooqTradeNoticeStore(database)), 3));
    var command =
        new ShopCommand(
            new ShopCommand.Wiring(
                shops,
                registry,
                new ShopLimits(Map.of(1, 5, 2, 10, 3, 15, 4, 20, 5, 25)),
                notices,
                new ShopBlocks(plugin, registry, Set.of(Material.CHEST)),
                "Admin Shop",
                new ShopAccess()));
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    dispatcher.getRoot().addChild(command.node());
    return dispatcher;
  }

  /** Records command opens while the real catalog checks dates and readiness. */
  private record RecordingCatalogs(ReadyServerShops delegate, List<String> opened)
      implements ServerShops {

    @Override
    public void open(Player player, String id, Location shopkeeper) {
      throw new AssertionError("the command should open the catalog at the player's location");
    }

    @Override
    public void open(Player player, String id) {
      opened.add(id);
    }

    @Override
    public boolean has(String id) {
      return delegate.has(id);
    }

    @Override
    public Set<String> catalogIds() {
      return delegate.catalogIds();
    }

    @Override
    public Set<String> openSeasonalCatalogIds() {
      return delegate.openSeasonalCatalogIds();
    }
  }

  @Test
  void itemInfoNamesAMaterialAndToggleMutesTradeMessages() throws InterruptedException {
    var alice = player("Alice", 1);

    assertThat(server.dispatchCommand(alice, "iteminfo coal")).isTrue();
    assertThat(server.dispatchCommand(alice, "shop toggle")).isTrue();
    var replies = awaitLine(alice, "Shop trade messages are off.");
    assertThat(server.dispatchCommand(alice, "iteminfo not-an-item")).isTrue();
    replies.addAll(messages(alice));

    assertThat(replies)
        .containsExactly(
            "[Shop]: coal stacks to 64.",
            "[Shop]: Shop trade messages are off.",
            "[Shop]: There is no item called \"not-an-item\".");
  }

  @Test
  void shopAccessTogglesTradingAtShopsYouMayOpen() {
    var alice = player("Alice", 1);

    assertThat(server.dispatchCommand(alice, "shop access")).isTrue();
    assertThat(server.dispatchCommand(alice, "shop access")).isTrue();

    assertThat(messages(alice))
        .containsExactly(
            "[Shop]: You can trade at shops whose stock you may open.",
            "[Shop]: You manage your own shops again.");
  }

  @Test
  void containersMustBeBlocks() {
    assertThat(ShopsPaper.containers(java.util.List.of("CHEST", "BARREL")))
        .isEqualTo(Set.of(Material.CHEST, Material.BARREL));
    assertThatThrownBy(() -> ShopsPaper.containers(java.util.List.of("CHEST", "DIAMOND", "NOPE")))
        .hasMessageContaining("[DIAMOND, NOPE]");
  }
}
