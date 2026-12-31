package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.economy.app.EconomyStatsRead;
import com.shepherdjerred.thestorm.skills.app.SkillStatsRead;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Pages;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import com.shepherdjerred.thestorm.stats.domain.SessionLedger;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;

/**
 * Specializations and track promotions. Skill levels are not here: storm-stats keeps them daily
 * from the player snapshots it already gets.
 */
public final class SkillDetails {
  private static final Duration PERIOD = Duration.ofHours(1);

  /** Stats covers 2026 onwards, by the Pacific days it counts in. */
  private static final Instant HISTORY_START =
      LocalDate.of(2026, 1, 1).atStartOfDay(SessionLedger.PACIFIC_ZONE).toInstant();

  /** The ledger reason of a track purchase is this followed by {@code <track>:<level>}. */
  private static final String PURCHASE = "track:";

  static final int LEDGER_PAGE = 500;

  private final Optional<SkillStatsRead> skills;
  private final Optional<EconomyStatsRead> economy;

  public SkillDetails(Optional<SkillStatsRead> skills, Optional<EconomyStatsRead> economy) {
    this.skills = skills;
    this.economy = economy;
  }

  public List<DetailStream<?>> streams() {
    return List.of(
        new DetailStream<>(
            DetailsWire.PLAYER_SPECIALIZATIONS,
            PERIOD,
            this::readSpecializations,
            new Pages<>(DetailsWire.MAX_PLAYERS, DetailsWire.PlayerSpecializations::new)),
        new DetailStream<>(
            DetailsWire.TRACK_PROMOTIONS,
            PERIOD,
            this::readPromotions,
            new Pages<>(DetailsWire.MAX_TRACK_PROMOTIONS, DetailsWire.TrackPromotions::new)));
  }

  /** A row per player, including those who have cleared every choice. */
  private CompletableFuture<List<Row<DetailsWire.Specializations>>> readSpecializations() {
    return skills
        .map(read -> read.specializations().thenApply(SkillDetails::specializationRows))
        .orElseGet(DetailStream::notCollected);
  }

  private static List<Row<DetailsWire.Specializations>> specializationRows(
      List<SkillStatsRead.PlayerSpecializations> players) {
    return players.stream()
        .map(player -> {
          var id = player.player().toString();
          var choices =
              player.choices().stream()
                  .map(choice ->
                      new DetailsWire.SkillSpecialization(
                          choice.skill(), choice.tier1(), choice.tier2()))
                  .toList();
          return new Row<>(id, new DetailsWire.Specializations(id, choices));
        })
        .toList();
  }

  /**
   * A row per track purchase in the ledger. A retired track's purchases keep the id they were made
   * under.
   */
  private CompletableFuture<List<Row<DetailsWire.TrackPromotion>>> readPromotions() {
    return economy
        .map(ledger -> promotionsAfter(ledger, 0, new ArrayList<>()))
        .orElseGet(DetailStream::notCollected);
  }

  private static CompletableFuture<List<Row<DetailsWire.TrackPromotion>>> promotionsAfter(
      EconomyStatsRead ledger, long afterId, List<Row<DetailsWire.TrackPromotion>> rows) {
    return ledger
        .serverPayments(PURCHASE, HISTORY_START, afterId, LEDGER_PAGE)
        .thenCompose(page -> {
          page.forEach(payment -> rows.add(promotion(payment)));
          return page.size() < LEDGER_PAGE
              ? CompletableFuture.completedFuture(rows)
              : promotionsAfter(ledger, page.getLast().ledgerId(), rows);
        });
  }

  private static Row<DetailsWire.TrackPromotion> promotion(EconomyStatsRead.ServerPayment payment) {
    var parts = payment.reason().substring(PURCHASE.length()).split(":", -1);
    if (parts.length != 2) {
      throw new IllegalStateException(
          "Ledger entry " + payment.ledgerId() + " is not a track purchase: " + payment.reason());
    }
    var reached =
        new DetailsWire.TrackLevel(
            parts[0],
            Integer.parseInt(parts[1]),
            payment.paid().amount(),
            payment.paid().at().toString());
    return new Row<>(
        Long.toString(payment.ledgerId()),
        new DetailsWire.TrackPromotion(payment.ledgerId(), payment.player().toString(), reached));
  }
}
