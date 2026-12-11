package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.util.HashSet;
import java.util.Set;
import net.kyori.adventure.text.Component;

/**
 * Settles contests after their event ends. There is no timer: the module checks when it enables and
 * when a player joins, and the store settles each occurrence once, so the first check after the
 * last day ranks the scores, records the prizes and announces the results.
 */
final class ContestResults {

  private static final int ANNOUNCED = 3;

  private final SeasonalRuntime runtime;
  private final Deliveries deliveries;
  private final Set<ActivityRef> checked = new HashSet<>();

  ContestResults(SeasonalRuntime runtime, Deliveries deliveries) {
    this.runtime = runtime;
    this.deliveries = deliveries;
  }

  /** Settles every contest whose latest occurrence is over and not yet settled. Main thread. */
  void settleDue() {
    if (!runtime.live().live()) {
      return;
    }
    var today = runtime.today();
    for (var event : runtime.config().events()) {
      var ended = event.window().latestEndedBefore(event.id(), today);
      for (var contest : event.activities(Activity.Contest.class)) {
        var ref = ActivityRef.of(ended, contest);
        if (checked.add(ref)) {
          settle(event, contest, ref);
        }
      }
    }
  }

  private void settle(SeasonEvent event, Activity.Contest contest, ActivityRef ref) {
    var _ =
        runtime
            .store()
            .settleContest(ref, contest, runtime.time().instant())
            .whenCompleteAsync(
                (settlement, failure) -> {
                  if (failure != null) {
                    checked.remove(ref);
                    runtime
                        .logger()
                        .error("Seasonal contest {} could not be settled", ref, failure);
                    return;
                  }
                  announce(event, contest, settlement);
                },
                runtime.scheduler().mainThread());
  }

  private void announce(
      SeasonEvent event, Activity.Contest contest, SeasonalStore.Settlement settlement) {
    if (!settlement.settledNow() || settlement.awards().isEmpty()) {
      return;
    }
    var server = runtime.plugin().getServer();
    server.broadcast(
        HouseStyle.success(
            event.title(), Component.text(SeasonalCopy.contestResults(contest.name()))));
    settlement.awards().stream()
        .filter(award -> award.standing().rank() <= ANNOUNCED)
        .forEach(award -> {
          var standing = award.standing();
          var name = server.getOfflinePlayer(standing.player()).getName();
          server.broadcast(
              HouseStyle.info(
                  event.title(),
                  Component.text(
                      SeasonalCopy.contestStanding(
                          standing.rank(),
                          name == null ? standing.player().toString() : name,
                          SeasonalText.number(standing.score())))));
        });
    for (var award : settlement.awards()) {
      var online = server.getPlayer(award.standing().player());
      if (online != null) {
        deliveries.deliver(online);
      }
    }
  }
}
