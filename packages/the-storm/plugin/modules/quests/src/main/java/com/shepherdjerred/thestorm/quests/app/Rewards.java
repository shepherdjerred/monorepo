package com.shepherdjerred.thestorm.quests.app;

import com.shepherdjerred.thestorm.core.result.Result;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Crystal and permission rewards. Futures complete off the main thread. */
public interface Rewards {

  /**
   * Pays {@code crystals} from the server account with {@code reason} in the ledger. Succeeds with
   * the amount in words ("750 crystals"), fails with why.
   */
  CompletableFuture<Result<String, String>> pay(
      UUID effect, UUID player, long crystals, String reason);

  /** Currency key and quantity for a quest payout. */
  record CurrencyAmount(String currencyKey, long amount) {}

  /** One currency reward payment request. */
  record CurrencyPayment(UUID effect, UUID player, CurrencyAmount value, String reason) {
    public String currencyKey() {
      return value.currencyKey();
    }

    public long amount() {
      return value.amount();
    }
  }

  /** Pays {@code payment.amount()} of {@code payment.currencyKey()} from the server. */
  default CompletableFuture<Result<String, String>> payCurrency(CurrencyPayment payment) {
    return CompletableFuture.completedFuture(
        Result.err("currency rewards are not wired: " + payment.currencyKey()));
  }

  /** Grants {@code permission} permanently. */
  CompletableFuture<Void> grant(UUID player, String permission);
}
