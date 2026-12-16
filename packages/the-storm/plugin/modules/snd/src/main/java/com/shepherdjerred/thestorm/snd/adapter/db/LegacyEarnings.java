package com.shepherdjerred.thestorm.snd.adapter.db;

import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_DAILY_EARNINGS;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH_PLAYER;

import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.snd.adapter.db.generated.tables.records.SndMatchPlayerRecord;
import com.shepherdjerred.thestorm.snd.app.store.MatchStore;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.jooq.DSLContext;
import org.jspecify.annotations.Nullable;

/**
 * Rebuilds legacy cap totals and uncertain reservations together, inside one writer transaction.
 */
final class LegacyEarnings {

  private LegacyEarnings() {}

  static void reconcile(DSLContext dsl, UUID player, List<MatchStore.LegacyPayment> payments) {
    var byMatch =
        payments.stream()
            .collect(Collectors.toUnmodifiableMap(MatchStore.LegacyPayment::matchId, p -> p));
    var rows =
        dsl.selectFrom(SND_MATCH_PLAYER)
            .where(SND_MATCH_PLAYER.PLAYER.eq(player.toString()))
            .and(SND_MATCH_PLAYER.CURRENCY.eq(CurrencyId.CRYSTALS.key()))
            .fetch();
    if (!rows.stream()
        .map(r -> UUID.fromString(r.getMatchId()))
        .toList()
        .containsAll(byMatch.keySet())) {
      throw new IllegalArgumentException("legacy receipts name another player's match");
    }
    var totals = new HashMap<LocalDate, Long>();
    for (var row : rows) {
      var payment = byMatch.get(UUID.fromString(row.getMatchId()));
      validate(row, payment);
      if (payment != null) {
        totals.merge(payment.day(), payment.credits(), Math::addExact);
      }
      reconcileReservation(dsl, row, payment);
    }
    dsl.deleteFrom(SND_DAILY_EARNINGS)
        .where(SND_DAILY_EARNINGS.PLAYER.eq(player.toString()))
        .execute();
    for (Map.Entry<LocalDate, Long> total : totals.entrySet()) {
      dsl.insertInto(SND_DAILY_EARNINGS)
          .set(SND_DAILY_EARNINGS.PLAYER, player.toString())
          .set(SND_DAILY_EARNINGS.DAY, total.getKey().toString())
          .set(SND_DAILY_EARNINGS.CREDITS, total.getValue())
          .execute();
    }
  }

  private static void validate(
      SndMatchPlayerRecord row, MatchStore.@Nullable LegacyPayment payment) {
    var status = MatchStore.PayoutStatus.valueOf(row.getPayoutStatus());
    if (payment == null) {
      if (status == MatchStore.PayoutStatus.PAID && row.getCreditsPaid() != 0) {
        throw new IllegalStateException("paid legacy payout has no receipt: " + row.getMatchId());
      }
    } else if (payment.credits() > row.getCreditsOwed()
        || status == MatchStore.PayoutStatus.NONE
        || (status == MatchStore.PayoutStatus.PAID && payment.credits() != row.getCreditsPaid())) {
      throw new IllegalStateException("legacy receipt disagrees with " + row.getMatchId());
    }
  }

  private static void reconcileReservation(
      DSLContext dsl, SndMatchPlayerRecord row, MatchStore.@Nullable LegacyPayment payment) {
    var status = MatchStore.PayoutStatus.valueOf(row.getPayoutStatus());
    if (status == MatchStore.PayoutStatus.PAYING || status == MatchStore.PayoutStatus.PENDING) {
      dsl.update(SND_MATCH_PLAYER)
          .set(
              SND_MATCH_PLAYER.PAYOUT_STATUS,
              payment == null
                  ? MatchStore.PayoutStatus.PENDING.name()
                  : MatchStore.PayoutStatus.PAYING.name())
          .set(SND_MATCH_PLAYER.CREDITS_PAID, payment == null ? 0L : payment.credits())
          .where(SND_MATCH_PLAYER.MATCH_ID.eq(row.getMatchId()))
          .and(SND_MATCH_PLAYER.PLAYER.eq(row.getPlayer()))
          .execute();
    }
  }
}
