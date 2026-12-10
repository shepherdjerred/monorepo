package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.util.List;
import org.bukkit.entity.Player;

/**
 * Delivers a player's pending reward claims: taken from the store in one write, given on the main
 * thread, and returned to the store if the player left in between.
 */
final class Deliveries {

  private final SeasonalRuntime runtime;
  private final RewardGiver giver;

  Deliveries(SeasonalRuntime runtime, RewardGiver giver) {
    this.runtime = runtime;
    this.giver = giver;
  }

  /** Gives {@code player} every reward waiting for them. Main thread. */
  void deliver(Player player) {
    var id = player.getUniqueId();
    var store = runtime.store();
    var _ =
        store
            .takePending(id, runtime.time().instant())
            .whenCompleteAsync(
                (claims, failure) -> {
                  if (failure != null) {
                    runtime
                        .logger()
                        .error("Seasonal rewards for {} could not be loaded", id, failure);
                    return;
                  }
                  if (claims.isEmpty()) {
                    return;
                  }
                  if (!player.isOnline()) {
                    var _ = store.release(id, claims);
                    return;
                  }
                  give(player, claims);
                },
                runtime.scheduler().mainThread());
  }

  private void give(Player player, List<SeasonalStore.Claim> claims) {
    for (var claim : claims) {
      giver.give(player, claim);
      var label =
          runtime.config().event(claim.eventId()).map(SeasonEvent::title).orElseGet(claim::eventId);
      SeasonalText.success(
          player, label, SeasonalCopy.rewardReceived(SeasonalText.describe(claim.rewards())));
    }
  }
}
