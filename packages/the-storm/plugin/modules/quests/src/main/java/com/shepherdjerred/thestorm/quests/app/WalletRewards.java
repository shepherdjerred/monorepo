package com.shepherdjerred.thestorm.quests.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** {@link Rewards} through the economy's wallets and a permission granter. */
public final class WalletRewards implements Rewards {

  private final Wallets wallets;
  private final MoneyFormatter formatter;
  private final PermissionGrants grants;

  public WalletRewards(Wallets wallets, MoneyFormatter formatter, PermissionGrants grants) {
    this.wallets = wallets;
    this.formatter = formatter;
    this.grants = grants;
  }

  @Override
  public CompletableFuture<Result<String, String>> pay(
      UUID effect, UUID player, long crystals, String reason) {
    return payMoney(effect, player, Money.crystals(crystals), reason);
  }

  @Override
  public CompletableFuture<Result<String, String>> payCurrency(CurrencyPayment payment) {
    return payMoney(
        payment.effect(),
        payment.player(),
        Money.of(CurrencyId.fromKey(payment.currencyKey()), payment.amount()),
        payment.reason());
  }

  private CompletableFuture<Result<String, String>> payMoney(
      UUID effect, UUID player, Money amount, String reason) {
    return wallets
        .transferOnce(
            new KeyedTransfer(
                effect, new AccountId.Server(), new AccountId.Player(player), amount, reason))
        .thenApply(result ->
            switch (result) {
              case Result.Ok<Receipt, EconomyError> _ -> Result.ok(formatter.words(amount));
              case Result.Err<Receipt, EconomyError>(var error) ->
                  Result.err("the bank refused the payment: " + error);
            });
  }

  @Override
  public CompletableFuture<Void> grant(UUID player, String permission) {
    return grants.grant(player, permission);
  }
}
