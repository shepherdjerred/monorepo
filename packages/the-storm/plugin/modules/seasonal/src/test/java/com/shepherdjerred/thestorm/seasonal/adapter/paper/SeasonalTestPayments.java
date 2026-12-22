package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Test double for {@link Wallets} used by seasonal reward delivery tests. */
final class SeasonalTestPayments implements Wallets {

  final List<KeyedTransfer> requests = new ArrayList<>();
  CompletableFuture<Result<Receipt, EconomyError>> result = new CompletableFuture<>();
  private final Instant now;

  SeasonalTestPayments(Instant now) {
    this.now = now;
  }

  void succeed() {
    result.complete(receipt(requests.getFirst()));
  }

  Result<Receipt, EconomyError> receipt(KeyedTransfer request) {
    return Result.ok(
        new Receipt(1, request.from(), request.to(), request.amount(), request.reason(), now));
  }

  @Override
  public CompletableFuture<Result<Receipt, EconomyError>> transferOnce(KeyedTransfer transfer) {
    requests.add(transfer);
    return result;
  }

  @Override
  public CompletableFuture<Money> balance(AccountId account, CurrencyId currency) {
    throw new UnsupportedOperationException();
  }

  @Override
  public CompletableFuture<Result<Receipt, EconomyError>> transfer(
      AccountId from, AccountId to, Money amount, String reason) {
    throw new UnsupportedOperationException();
  }

  @Override
  public CompletableFuture<Optional<Receipt>> receiptFor(UUID key) {
    throw new UnsupportedOperationException();
  }

  @Override
  public CompletableFuture<List<Wallets.Standing>> top(CurrencyId currency, int limit) {
    throw new UnsupportedOperationException();
  }
}
