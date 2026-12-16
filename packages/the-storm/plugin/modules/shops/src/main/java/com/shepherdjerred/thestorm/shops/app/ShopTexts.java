package com.shepherdjerred.thestorm.shops.app;

import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;
import com.shepherdjerred.thestorm.shops.domain.catalog.CatalogEntry;
import com.shepherdjerred.thestorm.shops.domain.sign.ItemNames;
import com.shepherdjerred.thestorm.shops.domain.trade.Direction;
import com.shepherdjerred.thestorm.shops.domain.trade.OwnerSummary;
import com.shepherdjerred.thestorm.shops.domain.trade.TradeProblem;
import com.shepherdjerred.thestorm.shops.domain.trade.TradeRecord;
import java.util.ArrayList;
import java.util.List;

/**
 * The words shops say, with prices written the economy's way in one currency: crystals for chest
 * and admin shops, or a catalog's own currency through {@link #in}.
 */
public final class ShopTexts {

  private final MoneyFormatter formatter;
  private final CurrencyId currency;

  /** Texts with prices in crystals. */
  public ShopTexts(MoneyFormatter formatter) {
    this(formatter, CurrencyId.CRYSTALS);
  }

  private ShopTexts(MoneyFormatter formatter, CurrencyId currency) {
    this.formatter = formatter;
    this.currency = currency;
  }

  /** The same texts with prices in {@code other}. */
  public ShopTexts in(CurrencyId other) {
    return other == currency ? this : new ShopTexts(formatter, other);
  }

  /**
   * The currency's plural name ("crystals", "Festival Tokens"): how the economy writes zero of it,
   * without the number.
   */
  private String currencyName() {
    var zero = formatter.words(Money.zero(currency));
    return zero.substring(zero.indexOf(' ') + 1);
  }

  /** "Bobert's Bakery is closed: ..." for a catalog whose seasonal event is not running. */
  public static String outOfSeason(String shopName, String event) {
    return ShopsCopy.catalogOutOfSeason(shopName, ItemNames.pretty(event));
  }

  /** {@code 16 Coal}. */
  public static String goods(int quantity, String material) {
    return ShopsCopy.tradeGoods(quantity, ItemNames.pretty(material));
  }

  public String words(long amount) {
    return formatter.words(Money.of(currency, amount));
  }

  public String symbol(long amount) {
    return formatter.symbol(Money.of(currency, amount));
  }

  /** To the customer after a completed trade. */
  public String completed(Direction direction, String goods, long price, String shopName) {
    return switch (direction) {
      case BUY -> ShopsCopy.tradeCompletedBuy(goods, shopName, words(price));
      case SELL -> ShopsCopy.tradeCompletedSell(goods, shopName, words(price));
    };
  }

  /** To a chest shop's owner, on the spot. */
  public String ownerNotice(TradeRecord trade) {
    var goods = goods(trade.quantity(), trade.material());
    return switch (trade.direction()) {
      case BUY -> ShopsCopy.tradeOwnerNoticeBuy(trade.customerName(), goods, words(trade.price()));
      case SELL ->
          ShopsCopy.tradeOwnerNoticeSell(trade.customerName(), goods, words(trade.price()));
    };
  }

  /** To a chest shop's owner on join: what their shops did while they were away. */
  public List<String> summary(OwnerSummary summary) {
    var lines = new ArrayList<String>();
    lines.add(
        summary.trades() == 1
            ? ShopsCopy.tradeSummaryHeaderOne(
                summary.trades(), words(summary.earned()), words(summary.spent()))
            : ShopsCopy.tradeSummaryHeaderMany(
                summary.trades(), words(summary.earned()), words(summary.spent())));
    for (var line : summary.lines()) {
      var goods = goods(line.quantity(), line.material());
      lines.add(
          switch (line.direction()) {
            case BUY -> ShopsCopy.tradeSummarySold(goods, words(line.crystals()));
            case SELL -> ShopsCopy.tradeSummaryBought(goods, words(line.crystals()));
          });
    }
    if (summary.more() > 0) {
      lines.add(ShopsCopy.tradeSummaryMore(summary.more()));
    }
    return List.copyOf(lines);
  }

  /** Why a trade did not happen, for the customer. */
  public String problem(TradeProblem problem, String itemName) {
    return switch (problem) {
      case TradeProblem.NotOffered(var direction) ->
          switch (direction) {
            case BUY -> ShopsCopy.tradeNotOfferedBuy(itemName);
            case SELL -> ShopsCopy.tradeNotOfferedSell(itemName);
          };
      case TradeProblem.ItemNotSet() -> ShopsCopy.tradeItemNotSet();
      case TradeProblem.OwnShop() -> ShopsCopy.tradeOwnShop();
      case TradeProblem.Busy() -> ShopsCopy.tradeBusy();
      case TradeProblem.TooFast() -> ShopsCopy.tradeTooFast();
      case TradeProblem.ShopClosed(var why) -> ShopsCopy.tradeShopClosed(why);
      case TradeProblem.OutOfStock(var available, var needed) ->
          ShopsCopy.tradeOutOfStock(available, itemName, needed);
      case TradeProblem.NoRoom(var space, var needed) ->
          ShopsCopy.tradeNoRoom(space, itemName, needed);
      case TradeProblem.NotEnoughItems(var held, var needed) ->
          ShopsCopy.tradeNotEnoughItems(held, itemName, needed);
      case TradeProblem.ShopFull(var space, var needed) ->
          ShopsCopy.tradeShopFull(space, itemName, needed);
      case TradeProblem.CustomerCannotPay(var balance, var required) ->
          ShopsCopy.tradeCustomerCannotPay(currencyName(), words(required), words(balance));
      case TradeProblem.OwnerCannotPay() -> ShopsCopy.tradeOwnerCannotPay();
      case TradeProblem.DailyLimitReached(var remaining, var requested) ->
          remaining == 0
              ? ShopsCopy.tradeDailyLimitExhausted(itemName)
              : ShopsCopy.tradeDailyLimitRemaining(remaining, itemName, requested);
    };
  }

  /** To the customer when a paid trade was undone. */
  public String refunded(TradeProblem problem, String itemName) {
    return ShopsCopy.tradeRefunded(problem(problem, itemName), currencyName());
  }

  /** To the customer when a paid trade was undone but the refund failed. */
  public String refundFailed(TradeProblem problem, String itemName) {
    return ShopsCopy.tradeRefundFailed(problem(problem, itemName));
  }

  /** A catalog entry's button in the shop menu: {@code 16 Coal}. */
  public static String entryLabel(CatalogEntry entry) {
    return goods(entry.quantity(), entry.itemKey());
  }

  /** A catalog entry's prices: {@code Buy 64 CR · Sell 16 CR}. */
  public String entryPrices(CatalogEntry entry) {
    var parts = new ArrayList<String>(2);
    entry.buy().ifPresent(price -> parts.add(ShopsCopy.catalogPriceBuy(symbol(price))));
    entry.sell().ifPresent(price -> parts.add(ShopsCopy.catalogPriceSell(symbol(price))));
    return String.join(ShopsCopy.catalogPriceSeparator(), parts);
  }
}
