package com.shepherdjerred.thestorm.economy.domain;

import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.Money;

/** Says, in a sentence a player understands, why a transfer was refused. */
public final class Explanations {

  private Explanations() {}

  public static String explain(EconomyError error, MoneyFormat format) {
    return switch (error) {
      case EconomyError.InsufficientFunds(var _, var balance, var required) ->
          EconomyCopy.errorInsufficientFunds(
              format.currency(required.currency()).plural(),
              format.words(required),
              format.words(balance));
      case EconomyError.ZeroAmount(var currency) ->
          EconomyCopy.errorZeroAmount(format.words(Money.of(currency, 1)));
      case EconomyError.SameAccount(var _) -> EconomyCopy.errorSameAccount();
    };
  }
}
