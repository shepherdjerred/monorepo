package com.shepherdjerred.thestorm.shops.adapter.db;

import static com.shepherdjerred.thestorm.shops.adapter.db.generated.Tables.SHOPS_HISTORICAL_IMPORT;
import static com.shepherdjerred.thestorm.shops.adapter.db.generated.Tables.SHOPS_SHOP;
import static com.shepherdjerred.thestorm.shops.adapter.db.generated.Tables.SHOPS_TRADE;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.select;
import static org.jooq.impl.DSL.sum;
import static org.jooq.impl.DSL.when;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jspecify.annotations.Nullable;

/**
 * SQLite analytics queries over the shops and trade log tables. Market totals count crystal trades
 * only; Festival Token catalog trades are not part of the crystal market.
 */
public final class JooqShopStatsRead implements ShopStatsRead {

  private static final String CRYSTALS = CurrencyId.CRYSTALS.key();

  private static final String PLAYER = "player";
  private static final String TOWN = "town";
  private static final String CHEST = "chest";
  private static final String BUY = "buy";
  private static final String SELL = "sell";

  private final StormDatabase database;
  private final Supplier<CompletableFuture<Set<Long>>> closedShops;

  /**
   * @param closedShops the ids of shops that are closed to trade, which storage does not record
   */
  public JooqShopStatsRead(
      StormDatabase database, Supplier<CompletableFuture<Set<Long>>> closedShops) {
    this.database = database;
    this.closedShops = closedShops;
  }

  @Override
  public CompletableFuture<List<Listing>> listings() {
    return closedShops
        .get()
        .thenCompose(closed ->
            database.read(dsl ->
                readListings(dsl).stream()
                    .filter(listing -> !closed.contains(listing.shopId()))
                    .toList()));
  }

  private static List<Listing> readListings(DSLContext dsl) {
    return dsl.selectFrom(SHOPS_SHOP)
        .where(
            SHOPS_SHOP.ITEM_MATERIAL.isNotNull(),
            SHOPS_SHOP.ID.notIn(
                select(SHOPS_HISTORICAL_IMPORT.SHOP_ID).from(SHOPS_HISTORICAL_IMPORT)))
        .orderBy(SHOPS_SHOP.ID)
        .fetch(row -> {
          var ownerId = row.getOwnerId();
          return new Listing(
              row.getId().longValue(),
              new ListingOwner(
                  OwnerKind.valueOf(row.getOwnerKind().toUpperCase(Locale.ROOT)),
                  ownerId == null ? null : UUID.fromString(ownerId),
                  row.getOwnerName()),
              new ListingItem(
                  requireColumn(row.getItemMaterial()),
                  requireColumn(row.getItemSpecial()) != 0,
                  row.getQuantity()),
              new ListingPrices(row.getBuyPrice(), row.getSellPrice()));
        });
  }

  @Override
  public CompletableFuture<List<RecordedName>> recordedNames() {
    return database.read(dsl ->
        dsl.selectDistinct(SHOPS_SHOP.OWNER_ID, SHOPS_SHOP.OWNER_NAME)
            .from(SHOPS_SHOP)
            .where(SHOPS_SHOP.OWNER_KIND.eq(PLAYER))
            .fetch(row ->
                new RecordedName(
                    UUID.fromString(requireColumn(row.value1())),
                    requireColumn(row.value2()),
                    null)));
  }

  @Override
  public CompletableFuture<Integer> ownerShopCount(UUID player) {
    var ownerId = player.toString();
    return database.read(dsl ->
        dsl.fetchCount(
            SHOPS_SHOP, SHOPS_SHOP.OWNER_KIND.eq(PLAYER), SHOPS_SHOP.OWNER_ID.eq(ownerId)));
  }

  @Override
  public CompletableFuture<Integer> currentShopCount(UUID player) {
    var ownerId = player.toString();
    return database.read(dsl ->
        dsl.fetchCount(
            SHOPS_SHOP,
            SHOPS_SHOP.OWNER_KIND.eq(PLAYER),
            SHOPS_SHOP.OWNER_ID.eq(ownerId),
            notImported()));
  }

  @Override
  public CompletableFuture<Progress> progress(UUID player) {
    var id = player.toString();
    var kind = org.jooq.impl.DSL.field(org.jooq.impl.DSL.name("owner_kind"), String.class);
    return database.read(dsl -> {
      var rows =
          dsl.select(
                  SHOPS_TRADE.CUSTOMER_ID,
                  SHOPS_TRADE.OWNER_ID,
                  SHOPS_TRADE.DIRECTION,
                  SHOPS_TRADE.ITEM_MATERIAL)
              .from(SHOPS_TRADE)
              .where(
                  SHOPS_TRADE.SOURCE.eq(CHEST),
                  kind.eq(PLAYER),
                  SHOPS_TRADE.CUSTOMER_ID.ne(SHOPS_TRADE.OWNER_ID))
              .and(SHOPS_TRADE.CUSTOMER_ID.eq(id).or(SHOPS_TRADE.OWNER_ID.eq(id)))
              .fetch();
      int customer = 0;
      int merchant = 0;
      boolean bought = false;
      boolean sold = false;
      var partners = new HashSet<String>();
      var merchants = new HashSet<String>();
      var materials = new HashSet<String>();
      for (var row : rows) {
        var owner = requireColumn(row.value2());
        materials.add(row.value4());
        if (row.value1().equals(id)) {
          customer++;
          partners.add(owner);
          merchants.add(owner);
          bought |= BUY.equals(row.value3());
          sold |= SELL.equals(row.value3());
        } else {
          merchant++;
          partners.add(row.value1());
        }
      }
      return new Progress(
          customer, merchant, bought, sold, partners.size(), materials.size(), merchants.size());
    });
  }

  @Override
  public CompletableFuture<MarketPulse> marketPulse(
      Instant since, int windowDays, int itemLimit, int merchantLimit) {
    if (itemLimit < 0 || merchantLimit < 0) {
      throw new IllegalArgumentException("limits must not be negative");
    }
    var sinceMillis = since.toEpochMilli();
    return database.read(dsl -> {
      var shopsByOwner = readShopsByOwner(dsl);
      int activeChestShops = 0;
      for (var shopCount : shopsByOwner.values()) {
        activeChestShops += shopCount;
      }
      var totals = readTotals(dsl, sinceMillis);
      var topItems =
          itemLimit == 0 ? List.<MarketItemRow>of() : readTopItems(dsl, sinceMillis, itemLimit);
      var topMerchants =
          merchantLimit == 0
              ? List.<MerchantRow>of()
              : readTopMerchants(dsl, sinceMillis, merchantLimit, shopsByOwner);
      return new MarketPulse(
          windowDays, activeChestShops, totals.trades(), totals.volume(), topItems, topMerchants);
    });
  }

  private static Map<UUID, Integer> readShopsByOwner(DSLContext dsl) {
    var rows =
        dsl.select(SHOPS_SHOP.OWNER_ID, count())
            .from(SHOPS_SHOP)
            .where(SHOPS_SHOP.OWNER_KIND.in(PLAYER, TOWN), notImported())
            .groupBy(SHOPS_SHOP.OWNER_ID)
            .fetch();
    var counts = new HashMap<UUID, Integer>();
    for (var row : rows) {
      counts.put(UUID.fromString(requireColumn(row.value1())), row.value2());
    }
    return counts;
  }

  private static Condition notImported() {
    return SHOPS_SHOP.ID.notIn(
        select(SHOPS_HISTORICAL_IMPORT.SHOP_ID).from(SHOPS_HISTORICAL_IMPORT));
  }

  private static TradeTotals readTotals(DSLContext dsl, long sinceMillis) {
    var row =
        dsl.select(count(), sum(SHOPS_TRADE.PRICE))
            .from(SHOPS_TRADE)
            .where(SHOPS_TRADE.AT.ge(sinceMillis), SHOPS_TRADE.CURRENCY.eq(CRYSTALS))
            .fetchSingle();
    return new TradeTotals(row.value1(), toLong(row.value2()));
  }

  private static List<MarketItemRow> readTopItems(DSLContext dsl, long sinceMillis, int limit) {
    var tradeCount = count();
    var quantitySum = sum(SHOPS_TRADE.QUANTITY);
    var volumeSum = sum(SHOPS_TRADE.PRICE);
    var buySum = sum(when(SHOPS_TRADE.DIRECTION.eq(BUY), 1).otherwise(0));
    var sellSum = sum(when(SHOPS_TRADE.DIRECTION.eq(SELL), 1).otherwise(0));
    return dsl.select(
            SHOPS_TRADE.ITEM_MATERIAL, tradeCount, quantitySum, volumeSum, buySum, sellSum)
        .from(SHOPS_TRADE)
        .where(SHOPS_TRADE.AT.ge(sinceMillis), SHOPS_TRADE.CURRENCY.eq(CRYSTALS))
        .groupBy(SHOPS_TRADE.ITEM_MATERIAL)
        .orderBy(volumeSum.desc(), tradeCount.desc(), SHOPS_TRADE.ITEM_MATERIAL.asc())
        .limit(limit)
        .fetch(row -> {
          int trades = row.value2();
          long volume = toLong(row.value4());
          long avgPrice = trades == 0 ? 0L : volume / trades;
          return new MarketItemRow(
              row.value1(),
              trades,
              toLong(row.value3()),
              volume,
              avgPrice,
              toInt(row.value5()),
              toInt(row.value6()));
        });
  }

  private static List<MerchantRow> readTopMerchants(
      DSLContext dsl, long sinceMillis, int limit, Map<UUID, Integer> shopsByOwner) {
    var tradeCount = count();
    var revenueSum = sum(SHOPS_TRADE.PRICE);
    return dsl.select(SHOPS_TRADE.OWNER_ID, tradeCount, revenueSum)
        .from(SHOPS_TRADE)
        .where(
            SHOPS_TRADE.AT.ge(sinceMillis),
            SHOPS_TRADE.SOURCE.eq(CHEST),
            SHOPS_TRADE.OWNER_ID.isNotNull())
        .groupBy(SHOPS_TRADE.OWNER_ID)
        .orderBy(revenueSum.desc(), tradeCount.desc(), SHOPS_TRADE.OWNER_ID.asc())
        .limit(limit)
        .fetch(row -> {
          var ownerId = UUID.fromString(requireColumn(row.value1()));
          return new MerchantRow(
              ownerId, shopsByOwner.getOrDefault(ownerId, 0), row.value2(), toLong(row.value3()));
        });
  }

  private static long toLong(@Nullable BigDecimal value) {
    return value == null ? 0L : value.longValueExact();
  }

  private static int toInt(@Nullable BigDecimal value) {
    return value == null ? 0 : value.intValueExact();
  }

  private static <T> T requireColumn(@Nullable T value) {
    if (value == null) {
      throw new IllegalStateException("a column the schema requires is NULL");
    }
    return value;
  }

  private record TradeTotals(int trades, long volume) {}
}
