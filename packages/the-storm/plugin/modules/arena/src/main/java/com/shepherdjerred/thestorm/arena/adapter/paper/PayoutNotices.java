package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.store.CrystalRewardStore.Payment;
import com.shepherdjerred.thestorm.arena.domain.game.Notice;
import com.shepherdjerred.thestorm.arena.domain.game.NoticeKind;
import com.shepherdjerred.thestorm.economy.app.Money;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Settles a classic arena's crystal payouts: counted in the run, and told to the player. */
final class PayoutNotices {

  private final GameRunner.Services services;
  private final RunCounter counter;

  PayoutNotices(GameRunner.Services services, RunCounter counter) {
    this.services = services;
    this.counter = counter;
  }

  /** Counts {@code payout} and tells {@code recipient} once it is known. */
  void settle(
      UUID recipient, int wave, NoticeKind kind, CompletableFuture<Optional<Payment>> payout) {
    counter.payout(recipient, kind == NoticeKind.DAILY_BONUS, payout);
    services
        .context()
        .onMain(
            payout,
            payment ->
                Optional.ofNullable(services.context().server().getPlayer(recipient))
                    .ifPresent(player -> {
                      if (payment.isPresent()) {
                        var crystals = Money.crystals(payment.orElseThrow().crystals());
                        services
                            .texts()
                            .notice(
                                player,
                                Notice.of(
                                    kind,
                                    Map.of(
                                        "amount", services.formatter().words(crystals),
                                        "wave", String.valueOf(wave))));
                      } else if (kind == NoticeKind.DAILY_BONUS) {
                        services
                            .texts()
                            .notice(
                                player,
                                Notice.of(NoticeKind.DAILY_BONUS_ALREADY_EARNED, "wave", wave));
                      }
                    }),
            "pay an arena reward");
  }
}
