package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.Occurrence;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * Handles post-event seasonal currency lifecycle:
 *
 * <ol>
 *   <li>During {@code lastDay + 1 .. lastDay + shopGraceDays}, joining players with a non-zero
 *       seasonal currency balance see a reminder to spend it before it expires.
 *   <li>Once the grace window ends ({@code lastDay + shopGraceDays + 1}), all remaining player
 *       balances in that event's currency are swept back to {@link AccountId.Server} via idempotent
 *       keyed transfers and recorded once in {@code seasonal_currency_expirations}.
 * </ol>
 */
final class SeasonalCurrencyExpiry {

  private static final int BATCH_LIMIT = 500;

  private final SeasonalRuntime runtime;
  private final Optional<Wallets> wallets;
  private final Optional<MoneyFormatter> formatter;
  private final ProductAnalytics analytics;
  private final Set<String> sweeping = new HashSet<>();

  private record Sweep(SeasonEvent event, Occurrence occurrence, String key) {}

  private record Totals(int players, long amount, boolean ok) {}

  SeasonalCurrencyExpiry(
      SeasonalRuntime runtime,
      Optional<Wallets> wallets,
      Optional<MoneyFormatter> formatter,
      ProductAnalytics analytics) {
    this.runtime = runtime;
    this.wallets = wallets;
    this.formatter = formatter;
    this.analytics = analytics;
  }

  /**
   * Notifies {@code player} if any ended event in its grace window still holds unspent currency.
   */
  void notifyOnJoin(Player player) {
    if (wallets.isEmpty() || !runtime.live().live()) {
      return;
    }
    var today = runtime.today();
    var wallet = wallets.orElseThrow();
    for (var grace : runtime.config().inGracePeriodOn(today)) {
      var event = grace.event();
      var shopCatalog =
          event.activities(Activity.Shop.class).stream()
              .map(Activity.Shop::catalog)
              .findFirst()
              .orElse("");
      if (shopCatalog.isEmpty()) {
        continue;
      }
      var currency = CurrencyId.fromKey(event.currency());
      var expiresOn = grace.occurrence().last().plusDays(event.shopGraceDays() + 1L);
      var _ =
          wallet
              .balance(new AccountId.Player(player.getUniqueId()), currency)
              .whenCompleteAsync(
                  (balance, failure) -> {
                    if (failure != null) {
                      runtime
                          .logger()
                          .error(
                              "Could not check grace-period balance for {}", event.id(), failure);
                      return;
                    }
                    if (!player.isOnline() || balance.amount() <= 0) {
                      return;
                    }
                    var formatted =
                        formatter
                            .map(fmt -> fmt.words(balance))
                            .orElseGet(() -> balance.amount() + " " + currency.key());
                    SeasonalText.info(
                        player,
                        event.title(),
                        SeasonalCopy.graceJoinNotice(
                            event.title(), formatted, shopCatalog, SeasonalText.day(expiresOn)));
                  },
                  runtime.scheduler().mainThread());
    }
  }

  /** Sweeps any recently ended event whose post-event grace window has closed. */
  void reconcile() {
    if (wallets.isEmpty() || !runtime.live().live()) {
      return;
    }
    var today = runtime.today();
    for (var event : runtime.config().events()) {
      event.expiredGraceOn(today).ifPresent(occurrence -> checkAndSweep(event, occurrence));
    }
  }

  private void checkAndSweep(SeasonEvent event, Occurrence occurrence) {
    var sweep = new Sweep(event, occurrence, event.id() + "/" + occurrence.year());
    if (!sweeping.add(sweep.key())) {
      return;
    }
    var _ =
        runtime
            .store()
            .isCurrencyExpired(event.id(), occurrence.year())
            .whenCompleteAsync(
                (alreadyDone, failure) -> {
                  if (failure != null) {
                    sweeping.remove(sweep.key());
                    runtime
                        .logger()
                        .error(
                            "Could not check seasonal expiry status for {}", sweep.key(), failure);
                    return;
                  }
                  if (alreadyDone) {
                    sweeping.remove(sweep.key());
                    return;
                  }
                  sweepBatch(sweep, new Totals(0, 0L, true));
                },
                runtime.scheduler().mainThread());
  }

  private void sweepBatch(Sweep sweep, Totals progress) {
    var currency = CurrencyId.fromKey(sweep.event().currency());
    var _ =
        wallets
            .orElseThrow()
            .top(currency, BATCH_LIMIT)
            .whenCompleteAsync(
                (holders, failure) -> {
                  if (failure != null) {
                    sweeping.remove(sweep.key());
                    runtime
                        .logger()
                        .error(
                            "Could not load balances to expire {}",
                            sweep.event().currency(),
                            failure);
                    return;
                  }
                  if (holders.isEmpty()) {
                    finishSweep(sweep, progress);
                    return;
                  }
                  expireHolders(sweep, holders, progress);
                },
                runtime.scheduler().mainThread());
  }

  private void expireHolders(Sweep sweep, List<Wallets.Standing> holders, Totals progress) {
    var chain = CompletableFuture.completedFuture(progress);
    for (var holder : holders) {
      if (holder.balance().amount() > 0) {
        chain =
            chain.thenCompose(totals ->
                totals.ok()
                    ? expireOne(sweep, holder, totals)
                    : CompletableFuture.completedFuture(totals));
      }
    }
    var _ =
        chain.whenCompleteAsync(
            (totals, failure) -> onBatchSettled(sweep, holders.size(), totals, failure),
            runtime.scheduler().mainThread());
  }

  private CompletableFuture<Totals> expireOne(Sweep sweep, Wallets.Standing holder, Totals totals) {
    var playerId = holder.account().uuid();
    var amount = holder.balance();
    var transferKey =
        UUID.nameUUIDFromBytes(
            ("seasonal:expire:"
                    + sweep.event().id()
                    + ":"
                    + sweep.occurrence().year()
                    + ":"
                    + playerId
                    + ":"
                    + amount.amount())
                .getBytes(UTF_8));
    return wallets
        .orElseThrow()
        .transferOnce(
            new KeyedTransfer(
                transferKey,
                holder.account(),
                new AccountId.Server(),
                amount,
                "seasonal expiry " + sweep.event().id() + " " + sweep.occurrence().year()))
        .thenApply(result -> applyExpiryResult(sweep, holder, result, totals));
  }

  private Totals applyExpiryResult(
      Sweep sweep, Wallets.Standing holder, Result<Receipt, EconomyError> result, Totals totals) {
    var playerId = holder.account().uuid();
    long expiredAmount = holder.balance().amount();
    return switch (result) {
      case Result.Ok<Receipt, EconomyError> _ -> {
        analytics.game(
            playerId,
            ProductAnalytics.GameEvent.SEASONAL_CURRENCY_EXPIRED,
            Map.of(
                "event",
                sweep.event().id(),
                "year",
                sweep.occurrence().year(),
                "currency",
                sweep.event().currency(),
                "amount",
                expiredAmount));
        yield new Totals(totals.players() + 1, totals.amount() + expiredAmount, true);
      }
      case Result.Err<Receipt, EconomyError>(var error) -> {
        runtime
            .logger()
            .warn("Could not expire {} for {}: {}", sweep.event().currency(), playerId, error);
        yield new Totals(totals.players(), totals.amount(), false);
      }
    };
  }

  private void onBatchSettled(
      Sweep sweep, int batchSize, Totals totals, @Nullable Throwable failure) {
    if (failure != null || !totals.ok()) {
      sweeping.remove(sweep.key());
      if (failure != null) {
        runtime.logger().error("Seasonal currency expiry failed for {}", sweep.key(), failure);
      }
      return;
    }
    if (batchSize < BATCH_LIMIT) {
      finishSweep(sweep, totals);
    } else {
      sweepBatch(sweep, totals);
    }
  }

  private void finishSweep(Sweep sweep, Totals totals) {
    var event = sweep.event();
    var occurrence = sweep.occurrence();
    var expiration =
        new SeasonalStore.CurrencyExpiration(
            event.id(),
            occurrence.year(),
            new SeasonalStore.SweepStats(totals.players(), totals.amount()),
            runtime.time().instant());
    var _ =
        runtime
            .store()
            .recordCurrencyExpired(expiration)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  sweeping.remove(sweep.key());
                  if (failure != null) {
                    runtime
                        .logger()
                        .error("Could not record seasonal expiry for {}", sweep.key(), failure);
                    return;
                  }
                  if (totals.players() > 0) {
                    runtime
                        .logger()
                        .info(
                            "Expired {} {} across {} players after {} {}",
                            totals.amount(),
                            event.currency(),
                            totals.players(),
                            event.id(),
                            occurrence.year());
                  }
                },
                runtime.scheduler().mainThread());
  }
}
