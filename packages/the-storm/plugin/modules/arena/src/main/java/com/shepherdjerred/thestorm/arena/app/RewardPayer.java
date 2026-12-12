package com.shepherdjerred.thestorm.arena.app;

import com.shepherdjerred.thestorm.arena.app.store.CrystalRewardStore;
import com.shepherdjerred.thestorm.arena.app.store.CrystalRewardStore.Milestone;
import com.shepherdjerred.thestorm.arena.app.store.CrystalRewardStore.Payment;
import com.shepherdjerred.thestorm.arena.domain.game.GameEffect.PayReward;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Pays wave rewards from the server account, each with an auditable ledger reason. */
public final class RewardPayer {

  private final Wallets wallets;
  private final CrystalRewardStore rewards;

  public RewardPayer(Wallets wallets, CrystalRewardStore rewards) {
    this.wallets = wallets;
    this.rewards = rewards;
  }

  /** Pays a boss-wave reward once in the specified match. */
  public CompletableFuture<Optional<Payment>> pay(String arena, UUID match, PayReward reward) {
    var id = key("arena:boss:" + match + ":" + reward.player() + ":" + reward.wave());
    return pay(
        new Payment(id, reward.player(), reward.crystals(), reason(arena, reward.wave())),
        Optional.empty());
  }

  public CompletableFuture<Optional<Payment>> daily(
      UUID player, long crystals, Milestone milestone) {
    var id = key("arena:daily:" + milestone.day() + ":" + player + ":" + milestone.wave());
    return pay(
        new Payment(id, player, crystals, "arena:daily:wave" + milestone.wave()),
        Optional.of(milestone));
  }

  /** Completes payouts left open by an interrupted or failed transfer. */
  public CompletableFuture<Void> recover() {
    return rewards
        .pending()
        .thenCompose(pending ->
            CompletableFuture.allOf(
                pending.stream().map(this::settle).toArray(CompletableFuture<?>[]::new)));
  }

  private CompletableFuture<Optional<Payment>> pay(Payment payment, Optional<Milestone> milestone) {
    return rewards
        .enqueue(payment, milestone)
        .thenCompose(saved ->
            saved
                .map(this::settle)
                .orElseGet(() -> CompletableFuture.completedFuture(Optional.empty())));
  }

  private CompletableFuture<Optional<Payment>> settle(Payment payment) {
    return wallets
        .transferOnce(
            new KeyedTransfer(
                payment.id(),
                new AccountId.Server(),
                new AccountId.Player(payment.player()),
                Money.crystals(payment.crystals()),
                payment.reason()))
        .thenCompose(result -> {
          if (!result.isOk()) {
            return CompletableFuture.failedFuture(
                new IllegalStateException("Arena reward " + payment.id() + " refused: " + result));
          }
          return rewards
              .markPaid(payment.id())
              .thenApply(marked -> marked ? Optional.of(payment) : Optional.empty());
        });
  }

  private static UUID key(String parts) {
    return UUID.nameUUIDFromBytes(parts.getBytes(StandardCharsets.UTF_8));
  }

  /** The ledger reason, such as {@code arena:colosseum:wave40}. */
  public static String reason(String arena, int wave) {
    return "arena:" + arena + ":wave" + wave;
  }
}
