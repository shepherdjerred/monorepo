package com.shepherdjerred.thestorm.seasonal.app;

import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.ActivityMeta;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.ActivityMetrics;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.ActivityResult;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.ActivitySnapshot;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.Dates;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.Edition;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.EventMeta;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.Result;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.Standing;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.YearlyEvent;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore.Played;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.Occurrence;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import java.time.Duration;
import java.time.InstantSource;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;

/** The yearly calendar and stored results behind {@link SeasonalStatsRead}. Safe on any thread. */
public final class SeasonalResults {
  private static final int FIRST_YEAR = 2026;
  private static final int STANDINGS = 50;

  /** Contributions are saved a few seconds late, so a day isn't over the moment it ends. */
  private static final Duration SAVING = Duration.ofMinutes(10);

  private final SeasonalConfig config;
  private final SeasonalStore store;
  private final InstantSource time;

  public SeasonalResults(SeasonalConfig config, SeasonalStore store, InstantSource time) {
    this.config = config;
    this.store = store;
    this.time = time;
  }

  public List<YearlyEvent> calendar() {
    var today = LocalDate.ofInstant(time.instant(), config.zone());
    return config.events().stream()
        .map(event ->
            new YearlyEvent(
                meta(event),
                dates(event.window().currentOrNext(event.id(), today)),
                event.activities().stream().map(SeasonalResults::meta).toList()))
        .toList();
  }

  public CompletableFuture<List<Result>> results() {
    return store
        .played()
        .thenCompose(played -> {
          var results = CompletableFuture.completedFuture(List.<Result>of());
          for (var one : played) {
            var event = config.event(one.eventId());
            if (one.year() >= FIRST_YEAR && event.isPresent()) {
              results =
                  results.thenCombine(result(event.orElseThrow(), one), SeasonalResults::append);
            }
          }
          return results;
        });
  }

  private CompletableFuture<Result> result(SeasonEvent event, Played played) {
    var occurrence = event.window().startingIn(event.id(), played.year());
    var saved = LocalDate.ofInstant(time.instant().minus(SAVING), config.zone());
    var edition =
        new Edition(played.year(), saved.isAfter(occurrence.last()), played.participants());
    var activities = CompletableFuture.completedFuture(List.<ActivityResult>of());
    for (var activity : event.activities()) {
      if (hasStats(activity)) {
        activities = activities.thenCombine(result(occurrence, activity), SeasonalResults::append);
      }
    }
    return activities.thenApply(
        found -> new Result(meta(event), dates(occurrence), edition, found));
  }

  private CompletableFuture<ActivityResult> result(Occurrence occurrence, Activity activity) {
    return store
        .activitySummary(ActivityRef.of(occurrence, activity), activity, STANDINGS)
        .thenApply(summary ->
            new ActivityResult(
                new ActivitySnapshot(
                    meta(activity),
                    new ActivityMetrics(summary.total(), target(activity), summary.participants()),
                    summary.leaders().stream()
                        .map(leader ->
                            new Standing(
                                leader.player(), leader.player().toString(), leader.value()))
                        .toList()),
                milestones(activity),
                activity instanceof Activity.Contest contest ? contest.prizedRanks() : 0));
  }

  public static boolean hasStats(Activity activity) {
    return activity instanceof Activity.Doors
        || activity instanceof Activity.Hunt
        || activity instanceof Activity.Goal
        || activity instanceof Activity.Contest;
  }

  public static ActivityMeta meta(Activity activity) {
    var kind =
        switch (activity) {
          case Activity.Doors _ -> "doors";
          case Activity.Hunt _ -> "hunt";
          case Activity.Goal _ -> "goal";
          case Activity.Contest _ -> "contest";
          case Activity.Drops _ -> "drops";
          case Activity.XpBoost _ -> "xp_boost";
          case Activity.Quests _ -> "quests";
          case Activity.Npc _ -> "npc";
          case Activity.Shop _ -> "shop";
        };
    return new ActivityMeta(activity.id(), activity.name(), kind);
  }

  /** What completes the activity, or 0 when nothing does. */
  public static long target(Activity activity) {
    return switch (activity) {
      case Activity.Doors doors -> doors.doors().size();
      case Activity.Hunt hunt -> hunt.items().size();
      case Activity.Goal goal -> goal.target();
      default -> 0L;
    };
  }

  private static List<Long> milestones(Activity activity) {
    return switch (activity) {
      case Activity.Hunt hunt -> hunt.tiers().stream().map(tier -> (long) tier.finds()).toList();
      case Activity.Goal goal -> goal.tiers().stream().map(tier -> tier.at()).toList();
      default -> List.of();
    };
  }

  private static EventMeta meta(SeasonEvent event) {
    return new EventMeta(event.id(), event.title(), event.theme(), event.currency());
  }

  private static Dates dates(Occurrence occurrence) {
    return new Dates(occurrence.first().toString(), occurrence.last().toString());
  }

  private static <T> List<T> append(List<T> existing, T value) {
    var next = new ArrayList<T>(existing);
    next.add(value);
    return List.copyOf(next);
  }
}
