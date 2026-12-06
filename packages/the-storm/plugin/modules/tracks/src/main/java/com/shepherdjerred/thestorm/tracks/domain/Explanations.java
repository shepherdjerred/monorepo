package com.shepherdjerred.thestorm.tracks.domain;

import com.shepherdjerred.thestorm.tracks.app.PurchaseProblem;
import com.shepherdjerred.thestorm.tracks.app.Quote;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.time.Duration;
import java.time.Instant;
import java.util.function.LongFunction;

/** Player-facing sentences for purchase and admin problems. */
public final class Explanations {

  /** What a player whose tracks failed to load is told. */
  public static final String LOAD_FAILED = TracksCopy.problemLoadFailed();

  private final TracksConfig config;
  private final LongFunction<String> crystals;

  /**
   * @param config track names
   * @param crystals writes an amount of crystals for a sentence (the economy's formatter)
   */
  public Explanations(TracksConfig config, LongFunction<String> crystals) {
    this.config = config;
    this.crystals = crystals;
  }

  /** {@code amount} crystals for a sentence, for example "1,500 crystals". */
  public String crystals(long amount) {
    return crystals.apply(amount);
  }

  /** {@code track}'s display name, for example "Mechanic". */
  public String name(Track track) {
    return config.info(track).displayName();
  }

  /** {@code track} at {@code level}, for example "Mechanic III". */
  public String ranked(Track track, int level) {
    return TracksCopy.formatRanked(name(track), Wording.numeral(level));
  }

  /** What {@code quote} buys and costs, for example "Mechanic II for 1,500 crystals". */
  public String offer(Quote quote) {
    return TracksCopy.formatOffer(ranked(quote.track(), quote.level()), crystals(quote.cost()));
  }

  /** Why a purchase was refused, as of {@code now}. */
  public String explain(PurchaseProblem problem, Instant now) {
    return switch (problem) {
      case PurchaseProblem.AlreadyMaxed(var track) -> TracksCopy.problemAlreadyMaxed(name(track));
      case PurchaseProblem.NotNextLevel(var track, var current, var requested) ->
          notNext(track, current, requested);
      case PurchaseProblem.AbovePrimary(var track, var requested, var primary, var primaryLevel) ->
          TracksCopy.problemAbovePrimary(
              ranked(primary, primaryLevel), Wording.numeral(requested), name(track));
      case PurchaseProblem.CoolingDown(var availableAt) ->
          TracksCopy.problemCoolingDown(Wording.wait(Duration.between(now, availableAt)));
      case PurchaseProblem.CannotAfford(var cost, var balance) ->
          TracksCopy.problemCannotAfford(crystals(cost), crystals(balance));
      case PurchaseProblem.QuoteChanged(var offered, var current) ->
          TracksCopy.problemQuoteChanged(offer(offered), offer(current));
      case PurchaseProblem.StillLoading() -> TracksCopy.problemStillLoading();
      case PurchaseProblem.LoadFailed() -> LOAD_FAILED;
      case PurchaseProblem.PermissionsUnavailable() -> TracksCopy.problemPermissionsUnavailable();
      case PurchaseProblem.ShuttingDown() -> TracksCopy.problemShuttingDown();
      case PurchaseProblem.AlreadyBuying() -> TracksCopy.problemAlreadyBuying();
      case PurchaseProblem.NotRecorded(var quote) ->
          TracksCopy.problemNotRecorded(ranked(quote.track(), quote.level()));
    };
  }

  /** Why an administrator's change was refused. */
  public String explain(AdminProblem problem) {
    return switch (problem) {
      case AdminProblem.AbovePrimary(var track, var level, var primary, var primaryLevel) ->
          TracksCopy.adminProblemAbovePrimary(ranked(track, level), ranked(primary, primaryLevel));
      case AdminProblem.BelowSecondary(var primary, var level, var secondary, var secondaryLevel) ->
          level == 0
              ? TracksCopy.adminProblemBelowSecondaryReset(
                  name(primary), ranked(secondary, secondaryLevel))
              : TracksCopy.adminProblemBelowSecondary(
                  name(primary), ranked(secondary, secondaryLevel), Wording.numeral(level));
      case AdminProblem.WouldChangePrimary(var primary) ->
          TracksCopy.adminProblemWouldChangePrimary(name(primary));
    };
  }

  private String notNext(Track track, int current, int requested) {
    if (current == 0) {
      return TracksCopy.problemStartAtOne(name(track));
    }
    return requested <= current
        ? TracksCopy.problemAlreadyOwned(ranked(track, current))
        : TracksCopy.problemTrainFirst(ranked(track, current + 1));
  }
}
