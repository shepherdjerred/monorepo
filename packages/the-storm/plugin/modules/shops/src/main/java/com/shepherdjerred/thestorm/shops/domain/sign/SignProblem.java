package com.shepherdjerred.thestorm.shops.domain.sign;

import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;
import com.shepherdjerred.thestorm.shops.domain.price.PriceProblem;
import com.shepherdjerred.thestorm.shops.domain.trade.Direction;

/** Why the lines on a shop sign cannot make a shop. */
public sealed interface SignProblem {

  /** The quantity line is empty. */
  record MissingQuantity() implements SignProblem {}

  /** The quantity line is not a whole number. */
  record NotAQuantity(String text) implements SignProblem {}

  /** The quantity is zero or larger than one trade may move. */
  record QuantityOutOfRange(String text, int max) implements SignProblem {}

  /** The price line is empty. */
  record MissingPrices() implements SignProblem {}

  /** Part of the price line is not {@code B <crystals>} or {@code S <crystals>}. */
  record NotAPrice(String text) implements SignProblem {}

  /** A price of zero; shops trade for at least one crystal. */
  record ZeroPrice(Direction side) implements SignProblem {}

  /** A price above the most a shop may ask. */
  record PriceTooHigh(Direction side, long max) implements SignProblem {}

  /** A price outside the configured band for that side. */
  record PriceOutOfBand(Direction side, long price, long min, long max) implements SignProblem {}

  /** The same side appears twice, as in {@code B 5:B 6}. */
  record SideTwice(Direction side) implements SignProblem {}

  /** More than two prices separated by {@code :}. */
  record TooManyPrices(int count) implements SignProblem {}

  /** The prices break a price rule, such as selling above the buy price. */
  record BadPrices(PriceProblem problem) implements SignProblem {}

  /** The item line is empty. */
  record MissingItem() implements SignProblem {}

  /** No item has this name. */
  record UnknownItem(String text) implements SignProblem {}

  /** The owner line is not a player or town name. */
  record BadOwner(String text) implements SignProblem {}

  /** A sentence for the player who wrote the sign. */
  default String describe() {
    return switch (this) {
      case MissingQuantity() -> ShopsCopy.signMissingQuantity();
      case NotAQuantity(var text) -> ShopsCopy.signNotAQuantity(text);
      case QuantityOutOfRange(var text, var max) -> ShopsCopy.signQuantityOutOfRange(max, text);
      case MissingPrices() -> ShopsCopy.signMissingPrices();
      case NotAPrice(var text) -> ShopsCopy.signNotAPrice(text);
      case ZeroPrice(var side) -> ShopsCopy.signZeroPrice(sideName(side));
      case PriceTooHigh(var side, var max) -> ShopsCopy.signPriceTooHigh(sideName(side), max);
      case PriceOutOfBand(var side, var price, var min, var max) ->
          ShopsCopy.signPriceOutOfBand(sideName(side), min, max, price);
      case SideTwice(var side) -> ShopsCopy.signSideTwice(side.id());
      case TooManyPrices(var count) -> ShopsCopy.signTooManyPrices(count);
      case BadPrices(var problem) -> ShopsCopy.signBadPrices(capitalize(problem.describe()));
      case MissingItem() -> ShopsCopy.signMissingItem();
      case UnknownItem(var text) -> ShopsCopy.signUnknownItem(text);
      case BadOwner(var text) -> ShopsCopy.signBadOwner(text);
    };
  }

  private static String sideName(Direction side) {
    return switch (side) {
      case BUY -> ShopsCopy.signSideBuy();
      case SELL -> ShopsCopy.signSideSell();
    };
  }

  private static String capitalize(String text) {
    return text.isEmpty() ? text : Character.toUpperCase(text.charAt(0)) + text.substring(1);
  }
}
