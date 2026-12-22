package com.shepherdjerred.thestorm.skills.adapter.integrations;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Wraps {@link Wallets} and {@link MoneyFormatter} for idempotent skill milestone Crystal payouts
 * and consistent currency formatting. Degrades gracefully when the economy module is disabled.
 */
public final class EconomyBridge {

  private final Optional<Wallets> wallets;
  private final Optional<MoneyFormatter> formatter;

  public EconomyBridge(Optional<Wallets> wallets, Optional<MoneyFormatter> formatter) {
    this.wallets = wallets;
    this.formatter = formatter;
  }

  public boolean isAvailable() {
    return wallets.isPresent();
  }

  /**
   * Pays {@code amount} Crystals to {@code player} using a deterministic idempotency key derived
   * from {@code player} and {@code key}. Returns {@code false} if economy is disabled, {@code
   * amount <= 0}, or the transfer fails.
   */
  public CompletableFuture<Boolean> awardMilestoneCrystals(UUID player, String key, long amount) {
    if (amount <= 0 || key.isBlank() || wallets.isEmpty()) {
      return CompletableFuture.completedFuture(false);
    }
    var transferKey =
        UUID.nameUUIDFromBytes(
            ("skills:milestone:" + player + ":" + key).getBytes(StandardCharsets.UTF_8));
    var transfer =
        new KeyedTransfer(
            transferKey,
            new AccountId.Server(),
            new AccountId.Player(player),
            Money.crystals(amount),
            "Skill milestone: " + key);
    return wallets
        .orElseThrow()
        .transferOnce(transfer)
        .thenApply(result -> result instanceof Result.Ok<Receipt, EconomyError>);
  }

  /** Formats {@code amount} Crystals using the economy module's configured wording. */
  public String format(long amount) {
    if (formatter.isPresent()) {
      return formatter.orElseThrow().words(Money.crystals(Math.max(0L, amount)));
    }
    long safe = Math.max(0L, amount);
    return safe == 1L
        ? SkillsCopy.economyCrystalSingular(safe)
        : SkillsCopy.economyCrystalPlural(safe);
  }
}
