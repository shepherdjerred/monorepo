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
import org.jspecify.annotations.Nullable;

/**
 * Settles a player's durable rewards before taking each claim for physical delivery. A failed
 * transfer leaves the claim pending without giving physical items.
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
            .pending(id)
            .whenCompleteAsync(
                (claims, failure) -> {
                  if (failure != null) {
                    runtime
                        .logger()
                        .error("Seasonal rewards for {} could not be loaded", id, failure);
                    return;
                  }
                  if (eligiblePlayer(id) != null) {
                    claims.forEach(claim -> settle(id, claim));
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void settle(UUID id, SeasonalStore.Claim claim) {
    List<ItemStack> items;
    try {
      items = giver.prepare(claim);
    } catch (RuntimeException failure) {
      runtime
          .logger()
          .error("Seasonal reward {} could not be prepared", claim.rewardKey(), failure);
      return;
    }
    var _ =
        giver
            .persist(id, claim)
            .whenCompleteAsync(
                (refusal, failure) -> {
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
                  } else if (eligiblePlayer(id) != null) {
                    take(id, claim, items);
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void take(UUID id, SeasonalStore.Claim claim, List<ItemStack> items) {
    var _ =
        runtime
            .store()
            .take(id, claim, runtime.time().instant())
            .whenCompleteAsync(
                (taken, failure) -> {
                  if (failure != null) {
                    runtime
                        .logger()
                        .error(
                            "Seasonal reward {} could not be claimed", claim.rewardKey(), failure);
                  } else if (taken) {
                    handOut(id, claim, items);
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void handOut(UUID id, SeasonalStore.Claim claim, List<ItemStack> items) {
    var player = eligiblePlayer(id);
    if (player == null) {
      release(id, claim);
      return;
    }
    giver.give(player, items);
    var label =
        runtime.config().event(claim.eventId()).map(SeasonEvent::title).orElseGet(claim::eventId);
    var currency =
        runtime
            .config()
            .event(claim.eventId())
            .map(event ->
                com.shepherdjerred.thestorm.economy.app.CurrencyId.fromKey(event.currency()));
    SeasonalText.success(
        player,
        label,
        SeasonalCopy.rewardReceived(
            SeasonalText.describe(claim.rewards(), currency, giver.formatter())));
  }

  private void release(UUID id, SeasonalStore.Claim claim) {
    var _ =
        runtime
            .store()
            .release(id, List.of(claim))
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    runtime
                        .logger()
                        .error(
                            "Seasonal rewards for {} could not be returned to pending",
                            id,
                            failure);
                    return;
                  }
                  var online = eligiblePlayer(id);
                  if (online != null) {
                    deliver(online);
                  }
                },
                runtime.scheduler().mainThread());
  }

  private @Nullable Player eligiblePlayer(UUID id) {
    var online = runtime.plugin().getServer().getPlayer(id);
    return online != null && runtime.eligible(online) ? online : null;
  }

  /** Retries pending rewards after a world or game-mode transition has restored its inventory. */
  void afterRestore(Player player) {
    runtime.scheduler().runOnMainThreadLater(Duration.ofMillis(50), () -> deliver(player));
  }
}
