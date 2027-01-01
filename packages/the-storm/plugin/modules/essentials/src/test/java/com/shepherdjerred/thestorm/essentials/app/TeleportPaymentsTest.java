package com.shepherdjerred.thestorm.essentials.app;

import static java.util.concurrent.CompletableFuture.completedFuture;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.essentials.app.store.TeleportAttemptStore;
import com.shepherdjerred.thestorm.essentials.app.store.TeleportUsageStore;
import com.shepherdjerred.thestorm.essentials.app.store.TeleportUsageStore.Confirmation;
import com.shepherdjerred.thestorm.essentials.domain.teleport.DailyFreeSpawn;
import com.shepherdjerred.thestorm.essentials.domain.teleport.Exemptions;
import com.shepherdjerred.thestorm.essentials.domain.teleport.OnCooldown;
import com.shepherdjerred.thestorm.essentials.domain.teleport.Quote;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPrice;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPricer;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPrices;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPricing;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportRamp;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportUsage;
import com.shepherdjerred.thestorm.essentials.testing.FakeClock;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

final class TeleportPaymentsTest {

  static final UUID PLAYER = UUID.fromString("00000000-0000-0000-0000-000000000001");
  static final AccountId WALLET = new AccountId.Player(PLAYER);

  /** Usage kept in memory. */
  static final class MemoryUsage implements TeleportUsageStore {
    final Map<UUID, TeleportUsage> usage = new HashMap<>();
    final java.util.Set<UUID> confirmed = new java.util.HashSet<>();
    final MemoryAttempts attempts;

    MemoryUsage(MemoryAttempts attempts) {
      this.attempts = attempts;
    }

    @Override
    public CompletableFuture<Optional<TeleportUsage>> find(
        UUID player, int paidHistoryLimit, LocalDate freeSpawnDay) {
      return completedFuture(
          Optional.ofNullable(usage.get(player))
              .map(found -> {
                var count = found.freeSpawnsOn(freeSpawnDay);
                var freeSpawns =
                    count == 0 ? Map.<LocalDate, Integer>of() : Map.of(freeSpawnDay, count);
                return new TeleportUsage(
                    found.cooldownUntil(),
                    found.paidArrivals().stream().limit(paidHistoryLimit).toList(),
                    freeSpawns);
              }));
    }

    @Override
    public CompletableFuture<Void> confirm(Confirmation confirmation) {
      if (confirmed.add(confirmation.operation())) {
        var current =
            usage
                .getOrDefault(confirmation.player(), TeleportUsage.EMPTY)
                .with(confirmation.kind(), confirmation.cooldownUntil());
        var arrivals = new ArrayList<>(current.paidArrivals());
        confirmation.paidArrival().ifPresent(arrivals::addFirst);
        var updated =
            new TeleportUsage(current.cooldownUntil(), arrivals, current.freeSpawnsByDay());
        if (confirmation.freeSpawnDay().isPresent()) {
          updated = updated.withFreeSpawnOn(confirmation.freeSpawnDay().orElseThrow());
        }
        usage.put(confirmation.player(), updated);
      }
      return attempts.delete(confirmation.operation());
    }
  }

  static final class MemoryAttempts implements TeleportAttemptStore {
    final Map<UUID, TeleportAttempt> attempts = new HashMap<>();

    @Override
    public CompletableFuture<Void> insert(TeleportAttempt attempt) {
      attempts.put(attempt.id(), attempt);
      return completedFuture(null);
    }

    @Override
    public CompletableFuture<List<TeleportAttempt>> pending() {
      return completedFuture(new ArrayList<>(attempts.values()));
    }

    @Override
    public CompletableFuture<Void> delete(UUID id) {
      attempts.remove(id);
      return completedFuture(null);
    }
  }

  final FakeClock clock = FakeClock.at("2026-09-25T12:00:00Z");
  final FakeWallets wallets = new FakeWallets();
  final MemoryAttempts attempts = new MemoryAttempts();
  final MemoryUsage usage = new MemoryUsage(attempts);
  final TeleportPayments payments =
      new TeleportPayments(
          new TeleportPricer(pricing()),
          new TeleportPayments.Stores(usage, attempts),
          wallets,
          clock);

  static TeleportPricing pricing() {
    var price = new TeleportPrice(25, Duration.ofMinutes(1));
    return new TeleportPricing(
        new TeleportPrices(
            new TeleportPrice(0, Duration.ZERO),
            price,
            new TeleportPrice(25, Duration.ofMinutes(1)),
            price,
            price,
            price),
        Duration.ofDays(7),
        DailyFreeSpawn.NONE,
        new TeleportRamp(Duration.ofMinutes(20), 10, 50));
  }

  Result<Quote, TeleportRefusal> charge(TeleportKind kind, Exemptions exemptions) {
    return charged(kind, exemptions).map(TeleportPayments.Charge::quote);
  }

  Result<TeleportPayments.Charge, TeleportRefusal> charged(
      TeleportKind kind, Exemptions exemptions) {
    return payments
        .quote(PLAYER, kind, exemptions)
        .thenCompose(quoted ->
            quoted.fold(
                quote -> payments.charge(PLAYER, quote),
                refusal ->
                    completedFuture(Result.<TeleportPayments.Charge, TeleportRefusal>err(refusal))))
        .join();
  }

  /** A teleport that went through: charged, then confirmed on arrival. */
  Result<Quote, TeleportRefusal> pay(TeleportKind kind, Exemptions exemptions) {
    var result = charged(kind, exemptions);
    if (result instanceof Result.Ok<TeleportPayments.Charge, TeleportRefusal>(var payment)) {
      payments.confirm(PLAYER, payment).join();
    }
    return result.map(TeleportPayments.Charge::quote);
  }

  static Quote ok(Result<Quote, TeleportRefusal> result) {
    return result.fold(
        quote -> quote,
        error -> {
          throw new AssertionError(error);
        });
  }

  static TeleportPayments.Charge okCharge(Result<TeleportPayments.Charge, TeleportRefusal> result) {
    return result.fold(
        charge -> charge,
        error -> {
          throw new AssertionError(error);
        });
  }

  @Test
  void chargingRecordsNoUsageUntilConfirmed() {
    wallets.deposit(WALLET, 100);

    var charge =
        charged(TeleportKind.HOME, Exemptions.NONE)
            .fold(
                c -> c,
                e -> {
                  throw new AssertionError(e);
                });

    assertThat(wallets.balanceOf(WALLET)).isEqualTo(75);
    assertThat(usage.usage).isEmpty();
    payments.confirm(PLAYER, charge).join();
    assertThat(usage.usage).containsKey(PLAYER);
    assertThat(attempts.attempts).isEmpty();
  }

  @Test
  void aRefundedTeleportCostsNothingAndDoesNotEscalate() {
    wallets.deposit(WALLET, 100);

    var failed =
        charged(TeleportKind.HOME, Exemptions.NONE)
            .fold(
                c -> c,
                e -> {
                  throw new AssertionError(e);
                });
    payments.refund(failed).join();
    var retry = ok(charge(TeleportKind.HOME, Exemptions.NONE));

    assertThat(retry.cost()).isEqualTo(25);
    assertThat(retry.cooldown()).isEqualTo(Duration.ofMinutes(1));
    assertThat(wallets.balanceOf(WALLET)).isEqualTo(75);
  }

  @Test
  void chargesThePlayerIntoTheServerAccountWithTheKindAsReason() {
    wallets.deposit(WALLET, 100);

    var paid = pay(TeleportKind.HOME, Exemptions.NONE);

    assertThat(paid.map(Quote::cost)).isEqualTo(Result.ok(25L));
    assertThat(wallets.balanceOf(WALLET)).isEqualTo(75);
    assertThat(wallets.receipts())
        .singleElement()
        .satisfies(receipt -> {
          assertThat(receipt.from()).isEqualTo(WALLET);
          assertThat(receipt.to()).isEqualTo(new AccountId.Server());
          assertThat(receipt.reason()).isEqualTo("teleport:home");
        });
    assertThat(java.util.Objects.requireNonNull(usage.usage.get(PLAYER)).until(TeleportKind.HOME))
        .isEqualTo(clock.instant().plus(Duration.ofMinutes(1)));
  }

  @Test
  void repeatPaymentsRiseToTheCapAndResetAfterABreak() {
    wallets.deposit(WALLET, 500);
    for (var price : List.of(25L, 35L, 45L, 55L, 65L, 75L, 75L)) {
      assertThat(pay(TeleportKind.HOME, Exemptions.NONE).map(Quote::cost))
          .isEqualTo(Result.ok(price));
      clock.advance(Duration.ofMinutes(1));
    }
    clock.advance(Duration.ofMinutes(19));
    assertThat(pay(TeleportKind.HOME, Exemptions.NONE).map(Quote::cost)).isEqualTo(Result.ok(25L));
    assertThat(wallets.balanceOf(WALLET)).isEqualTo(100);
  }

  @Test
  void insufficientFundsRefusesWithoutRecordingUsage() {
    wallets.deposit(WALLET, 24);

    var paid = pay(TeleportKind.HOME, Exemptions.NONE);

    assertThat(paid).isEqualTo(Result.err(new TeleportRefusal.CannotAfford(24, 25)));
    assertThat(wallets.balanceOf(WALLET)).isEqualTo(24);
    assertThat(wallets.receipts()).isEmpty();
    assertThat(usage.usage).isEmpty();
  }

  @Test
  void aCooldownRefusesBeforeAnyCharge() {
    wallets.deposit(WALLET, 100);
    pay(TeleportKind.HOME, Exemptions.NONE);
    clock.advance(Duration.ofSeconds(30));

    var paid = pay(TeleportKind.HOME, Exemptions.NONE);

    assertThat(paid)
        .isEqualTo(
            Result.err(
                new TeleportRefusal.Cooldown(
                    new OnCooldown(TeleportKind.HOME, Duration.ofSeconds(30)))));
    assertThat(wallets.receipts()).hasSize(1);
  }

  @Test
  void cooldownsDoNotCrossKinds() {
    wallets.deposit(WALLET, 100);
    pay(TeleportKind.HOME, Exemptions.NONE);

    assertThat(pay(TeleportKind.WARP, Exemptions.NONE).map(Quote::cost)).isEqualTo(Result.ok(35L));
    assertThat(wallets.balanceOf(WALLET)).isEqualTo(40);
  }

  @Test
  void freeTeleportsMoveNoCrystalsButStillCount() {
    var paid = pay(TeleportKind.SPAWN, Exemptions.NONE);
    var exempt = pay(TeleportKind.HOME, new Exemptions(true, false));

    assertThat(paid.map(Quote::cost)).isEqualTo(Result.ok(0L));
    assertThat(exempt.map(Quote::cost)).isEqualTo(Result.ok(0L));
    assertThat(wallets.receipts()).isEmpty();
    assertThat(java.util.Objects.requireNonNull(usage.usage.get(PLAYER)).cooldownUntil())
        .containsKeys(TeleportKind.SPAWN, TeleportKind.HOME);
  }

  @Test
  void quotingDoesNotChargeOrRecord() {
    wallets.deposit(WALLET, 100);

    var quote = payments.quote(PLAYER, TeleportKind.HOME, Exemptions.NONE).join();

    assertThat(quote.map(Quote::cost)).isEqualTo(Result.ok(25L));
    assertThat(wallets.receipts()).isEmpty();
    assertThat(usage.usage).isEmpty();
  }

  @Test
  void refundsReturnTheCrystals() {
    wallets.deposit(WALLET, 100);
    var charge =
        charged(TeleportKind.HOME, Exemptions.NONE)
            .fold(
                q -> q,
                e -> {
                  throw new AssertionError(e);
                });

    payments.refund(charge).join();

    assertThat(wallets.balanceOf(WALLET)).isEqualTo(100);
    assertThat(wallets.receipts().getLast().reason()).isEqualTo("teleport:refund:home");
  }

  @Test
  void refundingAFreeTeleportDoesNothing() {
    var charge =
        charged(TeleportKind.SPAWN, Exemptions.NONE)
            .fold(
                q -> q,
                e -> {
                  throw new AssertionError(e);
                });

    payments.refund(charge).join();

    assertThat(wallets.receipts()).isEmpty();
  }

  @Test
  void startupRefundsACommittedChargeLeftWithoutArrivalConfirmation() {
    wallets.deposit(WALLET, 100);
    var charge =
        charged(TeleportKind.HOME, Exemptions.NONE)
            .fold(
                c -> c,
                e -> {
                  throw new AssertionError(e);
                });

    assertThat(wallets.balanceOf(WALLET)).isEqualTo(75);
    assertThat(attempts.attempts).containsKey(charge.attempt().orElseThrow().id());

    var recovered =
        new TeleportPayments(
            new TeleportPricer(pricing()),
            new TeleportPayments.Stores(usage, attempts),
            wallets,
            clock);
    recovered.loaded().join();
    var repeated =
        new TeleportPayments(
            new TeleportPricer(pricing()),
            new TeleportPayments.Stores(usage, attempts),
            wallets,
            clock);
    repeated.loaded().join();

    assertThat(wallets.balanceOf(WALLET)).isEqualTo(100);
    assertThat(wallets.receipts()).hasSize(2);
    assertThat(usage.usage).isEmpty();
    assertThat(attempts.attempts).isEmpty();
  }

  @Test
  void arrivalSavedBeforeConfirmationRetainsTheChargeAndOriginalCooldown() {
    wallets.deposit(WALLET, 100);
    var mover = UUID.randomUUID();
    var quote = ok(payments.quote(PLAYER, TeleportKind.HOME, Exemptions.NONE).join());
    var charge = okCharge(payments.charge(PLAYER, mover, quote).join());
    var arrived = clock.instant();
    var marker = TeleportPayments.marker(charge, arrived);
    clock.advance(Duration.ofMinutes(1));
    var recovered =
        new TeleportPayments(
            new TeleportPricer(pricing()),
            new TeleportPayments.Stores(
                usage,
                attempts,
                id -> {
                  assertThat(id).isEqualTo(mover);
                  return completedFuture(Optional.of(marker));
                }),
            wallets,
            clock);
    recovered.loaded().join();

    assertThat(wallets.balanceOf(WALLET)).isEqualTo(75);
    assertThat(wallets.receipts()).hasSize(1);
    assertThat(attempts.attempts).isEmpty();
    var saved = java.util.Objects.requireNonNull(usage.usage.get(PLAYER));
    assertThat(saved.paidArrivals()).containsExactly(arrived);
    assertThat(saved.cooldownUntil())
        .containsEntry(TeleportKind.HOME, arrived.plus(quote.cooldown()));
  }

  @Test
  void startupDiscardsAnObligationWithNoLedgerCharge() {
    var attempt = new TeleportAttempt(UUID.randomUUID(), PLAYER, TeleportKind.HOME, 25);
    attempts.attempts.put(attempt.id(), attempt);

    var recovered =
        new TeleportPayments(
            new TeleportPricer(pricing()),
            new TeleportPayments.Stores(usage, attempts),
            wallets,
            clock);
    recovered.loaded().join();

    assertThat(attempts.attempts).isEmpty();
    assertThat(wallets.receipts()).isEmpty();
  }

  @Test
  void dailyFreeSpawnIsRecordedOnlyOnConfirmAndDoesNotAddToPaidRamp() {
    var paidSpawn = new TeleportPrice(10, Duration.ofSeconds(30));
    var normal = new TeleportPrice(25, Duration.ofMinutes(1));
    var dailyPricing =
        new TeleportPricing(
            new TeleportPrices(paidSpawn, normal, normal, normal, normal, normal),
            Duration.ofDays(7),
            new DailyFreeSpawn(1, "America/Los_Angeles"),
            new TeleportRamp(Duration.ofMinutes(20), 10, 50));
    var dailyPayments =
        new TeleportPayments(
            new TeleportPricer(dailyPricing),
            new TeleportPayments.Stores(usage, attempts),
            wallets,
            clock);
    wallets.deposit(WALLET, 100);

    // Quoting and cancelling before confirm does not spend the daily free spawn.
    var unconfirmed =
        okCharge(
            dailyPayments
                .quote(PLAYER, TeleportKind.SPAWN, Exemptions.NONE)
                .thenCompose(q -> dailyPayments.charge(PLAYER, ok(q)))
                .join());
    assertThat(unconfirmed.quote().dailyFreeSpawn()).isTrue();
    dailyPayments.refund(unconfirmed).join();
    assertThat(usage.usage).isEmpty();

    // First confirmed /spawn is free and leaves paidArrivals empty.
    var firstQuote = ok(dailyPayments.quote(PLAYER, TeleportKind.SPAWN, Exemptions.NONE).join());
    assertThat(firstQuote.cost()).isZero();
    assertThat(firstQuote.dailyFreeSpawn()).isTrue();
    var firstCharge = okCharge(dailyPayments.charge(PLAYER, firstQuote).join());
    dailyPayments.confirm(PLAYER, firstCharge).join();
    assertThat(wallets.balanceOf(WALLET)).isEqualTo(100);
    assertThat(dailyPayments.history(PLAYER).join().paidArrivals()).isEmpty();

    // Second /spawn after cooldown on the same Pacific day charges base 10 without surcharge.
    clock.advance(Duration.ofSeconds(30));
    var secondQuote = ok(dailyPayments.quote(PLAYER, TeleportKind.SPAWN, Exemptions.NONE).join());
    assertThat(secondQuote.cost()).isEqualTo(10);
    assertThat(secondQuote.dailyFreeSpawn()).isFalse();
    var secondCharge = okCharge(dailyPayments.charge(PLAYER, secondQuote).join());
    dailyPayments.confirm(PLAYER, secondCharge).join();
    assertThat(wallets.balanceOf(WALLET)).isEqualTo(90);
    assertThat(dailyPayments.history(PLAYER).join().paidArrivals()).hasSize(1);

    // Next Pacific day (clock started at 2026-09-25 05:00 PDT; +19h is 2026-09-26 00:00 PDT).
    clock.advance(Duration.ofHours(19));
    var nextDayQuote = ok(dailyPayments.quote(PLAYER, TeleportKind.SPAWN, Exemptions.NONE).join());
    assertThat(nextDayQuote.cost()).isZero();
    assertThat(nextDayQuote.dailyFreeSpawn()).isTrue();
  }
}
