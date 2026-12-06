package com.shepherdjerred.thestorm.npcs.app;

import com.shepherdjerred.thestorm.npcs.domain.NpcsCopy;
import com.shepherdjerred.thestorm.tracks.app.PurchaseProblem;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.time.Duration;
import java.time.InstantSource;
import java.util.Locale;
import java.util.function.LongFunction;

/** What a trainer says when a purchase cannot happen. */
public final class TrainerWording {

  private final LongFunction<String> crystals;
  private final InstantSource time;

  /**
   * @param crystals formats an amount of crystals for a sentence
   * @param time the clock, for cooldowns
   */
  public TrainerWording(LongFunction<String> crystals, InstantSource time) {
    this.crystals = crystals;
    this.time = time;
  }

  /** The track's name as players read it, such as {@code Shopkeeper}. */
  public static String trackName(Track track) {
    var id = track.id();
    return id.substring(0, 1).toUpperCase(Locale.ROOT) + id.substring(1);
  }

  public String crystals(long amount) {
    return crystals.apply(amount);
  }

  public String explain(PurchaseProblem problem) {
    return switch (problem) {
      case PurchaseProblem.AlreadyMaxed(var track) ->
          NpcsCopy.trainerProblemAlreadyMaxed(trackName(track));
      case PurchaseProblem.NotNextLevel(var track, var current, var _) ->
          NpcsCopy.trainerProblemNotNextLevel(trackName(track), current);
      case PurchaseProblem.AbovePrimary(var track, var _, var primary, var primaryLevel) ->
          NpcsCopy.trainerProblemAbovePrimary(trackName(track), trackName(primary), primaryLevel);
      case PurchaseProblem.CoolingDown(var availableAt) ->
          NpcsCopy.trainerProblemCoolingDown(wait(Duration.between(time.instant(), availableAt)));
      case PurchaseProblem.CannotAfford(var cost, var balance) ->
          NpcsCopy.trainerProblemCannotAfford(crystals(cost), crystals(balance));
      case PurchaseProblem.QuoteChanged _ -> NpcsCopy.trainerProblemQuoteChanged();
      case PurchaseProblem.StillLoading() -> NpcsCopy.trainerProblemStillLoading();
      case PurchaseProblem.LoadFailed() -> NpcsCopy.trainerProblemLoadFailed();
      case PurchaseProblem.PermissionsUnavailable() ->
          NpcsCopy.trainerProblemPermissionsUnavailable();
      case PurchaseProblem.ShuttingDown() -> NpcsCopy.trainerProblemShuttingDown();
      case PurchaseProblem.AlreadyBuying() -> NpcsCopy.trainerProblemAlreadyBuying();
      case PurchaseProblem.NotRecorded _ -> NpcsCopy.trainerProblemNotRecorded();
    };
  }

  /** A wait in whole hours and minutes, rounded up, at least one minute. */
  static String wait(Duration duration) {
    var minutes = Math.max(1, (duration.toSeconds() + 59) / 60);
    var hours = minutes / 60;
    var rest = minutes % 60;
    if (hours == 0) {
      return minutesText(rest);
    }
    var hoursText = hoursText(hours);
    return rest == 0 ? hoursText : NpcsCopy.trainerWaitHoursMinutes(hoursText, minutesText(rest));
  }

  private static String minutesText(long count) {
    return count == 1
        ? NpcsCopy.trainerWaitMinuteSingular(count)
        : NpcsCopy.trainerWaitMinutePlural(count);
  }

  private static String hoursText(long count) {
    return count == 1
        ? NpcsCopy.trainerWaitHourSingular(count)
        : NpcsCopy.trainerWaitHourPlural(count);
  }
}
