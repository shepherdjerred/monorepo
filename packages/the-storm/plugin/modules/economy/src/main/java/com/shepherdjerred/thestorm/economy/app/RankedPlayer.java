package com.shepherdjerred.thestorm.economy.app;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.players.PlayerNames;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;

/**
 * One row of a currency's leaderboard.
 *
 * @param account the player account
 * @param name the name they last joined under; empty for an account whose owner has not joined
 *     since names were recorded
 * @param balance its balance in the leaderboard's currency
 */
public record RankedPlayer(AccountId.Player account, Optional<String> name, Money balance) {

  public Wallets.Standing standing() {
    return new Wallets.Standing(account, balance);
  }

  /**
   * {@code ranked} in the same order with every name present: the recorded name, otherwise the one
   * {@code names} resolves, which is never a raw id.
   */
  public static CompletableFuture<List<RankedPlayer>> named(
      List<RankedPlayer> ranked, PlayerNames names) {
    var unnamed =
        ranked.stream()
            .filter(row -> row.name().isEmpty())
            .map(row -> row.account().uuid())
            .toList();
    if (unnamed.isEmpty()) {
      return CompletableFuture.completedFuture(ranked);
    }
    return names
        .displayNames(unnamed)
        .thenApply(found ->
            ranked.stream()
                .map(row ->
                    row.name().isPresent()
                        ? row
                        : new RankedPlayer(
                            row.account(),
                            Optional.of(requireNonNull(found.get(row.account().uuid()))),
                            row.balance()))
                .toList());
  }
}
