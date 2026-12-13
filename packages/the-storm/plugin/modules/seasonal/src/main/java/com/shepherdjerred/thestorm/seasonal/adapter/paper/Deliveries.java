package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import com.shepherdjerred.thestorm.titles.app.TitleGrants;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * Delivers a player's pending reward claims: taken from the store in one write, given on the main
 * thread, and returned to the store if the player left in between.
 */
final class Deliveries {

  private final SeasonalRuntime runtime;
  private final RewardGiver giver;
  private final Optional<TitleGrants> titles;
  private final java.util.Set<String> titleDeliveries =
      java.util.concurrent.ConcurrentHashMap.newKeySet();

  Deliveries(SeasonalRuntime runtime, RewardGiver giver, Optional<TitleGrants> titles) {
    this.runtime = runtime;
    this.giver = giver;
    this.titles = titles;
  }

  Deliveries(SeasonalRuntime runtime, RewardGiver giver) {
    this(runtime, giver, Optional.empty());
  }

  void deliverTitles(UUID player) {
    titles.ifPresent(grants -> {
      var _ =
          runtime
              .store()
              .pendingTitles(player)
              .thenAccept(awards -> {
                for (var award : awards) {
                  var titleId = "seasonal_" + award.eventId() + "_" + award.year();
                  var flight = player + "/" + titleId;
                  if (!titleDeliveries.add(flight)) continue;
                  var future =
                      grants
                          .grantSeasonal(player, titleId, award.eventTitle(), award.earnedAt())
                          .thenCompose(ignored ->
                              runtime
                                  .store()
                                  .titleDelivered(player, award, runtime.time().instant()));
                  var _ = future.whenComplete((ignored, failure) -> titleDeliveries.remove(flight));
                  var _ =
                      future.exceptionally(failure -> {
                        runtime
                            .logger()
                            .error("Seasonal title {} could not be delivered", titleId, failure);
                        return null;
                      });
                }
              })
              .exceptionally(failure -> {
                runtime.logger().error("Seasonal titles could not be loaded", failure);
                return null;
              });
    });
  }

  /** Gives {@code player} every reward waiting for them. Main thread. */
  void deliver(Player player) {
    if (!player.isOnline() || !runtime.eligible(player)) {
      return;
    }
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
                  var online = runtime.plugin().getServer().getPlayer(id);
                  if (online == null || !runtime.eligible(online)) {
                    release(id, claims, true);
                    return;
                  }
                  give(id, claims);
                },
                runtime.scheduler().mainThread());
  }

  private void give(UUID id, List<SeasonalStore.Claim> claims) {
    for (var claim : claims) {
      List<ItemStack> items;
      try {
        items = giver.prepare(claim);
      } catch (RuntimeException failure) {
        runtime
            .logger()
            .error("Seasonal reward {} could not be prepared", claim.rewardKey(), failure);
        release(id, List.of(claim), false);
        continue;
      }
      var _ =
          giver
              .payCrystals(id, claim)
              .whenCompleteAsync(
                  (refusal, failure) -> {
                    var player = runtime.plugin().getServer().getPlayer(id);
                    if (failure != null
                        || refusal.isPresent()
                        || player == null
                        || !runtime.eligible(player)) {
                      release(id, List.of(claim), failure == null && refusal.isEmpty());
                      if (failure != null) {
                        runtime
                            .logger()
                            .error(
                                "Seasonal reward {} will retry on the next delivery",
                                claim.rewardKey(),
                                failure);
                      } else if (refusal.isPresent()) {
                        runtime
                            .logger()
                            .warn(
                                "Seasonal reward {} was refused and remains pending: {}",
                                claim.rewardKey(),
                                refusal.orElseThrow());
                      }
                      return;
                    }
                    giver.give(player, items);
                    var label =
                        runtime
                            .config()
                            .event(claim.eventId())
                            .map(SeasonEvent::title)
                            .orElseGet(claim::eventId);
                    SeasonalText.success(
                        player,
                        label,
                        SeasonalCopy.rewardReceived(SeasonalText.describe(claim.rewards())));
                  },
                  runtime.scheduler().mainThread());
    }
  }

  private void release(UUID player, List<SeasonalStore.Claim> claims, boolean retryRestored) {
    var _ =
        runtime
            .store()
            .release(player, claims)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    runtime
                        .logger()
                        .error(
                            "Seasonal rewards for {} could not be returned to pending",
                            player,
                            failure);
                    return;
                  }
                  var online = runtime.plugin().getServer().getPlayer(player);
                  if (retryRestored && online != null) {
                    deliver(online);
                  }
                },
                runtime.scheduler().mainThread());
  }

  /** Retries pending rewards after a world or game-mode transition has restored its inventory. */
  void afterRestore(Player player) {
    runtime.scheduler().runOnMainThreadLater(Duration.ofMillis(50), () -> deliver(player));
  }
}
