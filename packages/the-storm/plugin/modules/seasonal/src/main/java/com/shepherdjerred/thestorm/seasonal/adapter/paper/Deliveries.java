package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.snapshot.DeliveryProof;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import com.shepherdjerred.thestorm.titles.app.TitleGrants;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/**
 * Settles a player's durable rewards before taking each claim for physical delivery. A failed
 * transfer leaves the claim pending without giving physical items.
 */
final class Deliveries {

  private final DeliveryProof proof;
  private final SeasonalRuntime runtime;

  // Bukkit compares players by UUID, including disconnected bodies from a prior login.
  private final java.util.Map<UUID, java.lang.ref.WeakReference<Player>> recipients =
      new java.util.HashMap<>();

  private record Recipient(Player player, long revision) {}

  void quit(UUID player) {
    recipients.remove(player);
  }

  private final RewardGiver giver;
  private final Optional<TitleGrants> titles;
  private final java.util.Set<String> titleDeliveries =
      java.util.concurrent.ConcurrentHashMap.newKeySet();

  Deliveries(
      SeasonalRuntime runtime,
      RewardGiver giver,
      Optional<TitleGrants> titles,
      DeliveryProof proof) {
    this.proof = proof;
    this.runtime = runtime;
    this.giver = giver;
    this.titles = titles;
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
    recipients.put(id, new java.lang.ref.WeakReference<>(player));
    var recipient = new Recipient(player, runtime.sealed().sessions().revision(id));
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
                  if (eligible(recipient)) {
                    claims.forEach(claim -> settle(recipient, claim));
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void settle(Recipient recipient, SeasonalStore.Claim claim) {
    var id = recipient.player().getUniqueId();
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
                  } else if (eligible(recipient)) {
                    take(recipient, claim, items);
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void take(Recipient recipient, SeasonalStore.Claim claim, List<ItemStack> items) {
    var player = recipient.player();
    var id = player.getUniqueId();
    var key =
        new NamespacedKey(
            runtime.plugin(),
            "seasonal_claim_"
                + UUID.nameUUIDFromBytes(
                    (claim.eventId() + "/" + claim.year() + "/" + claim.rewardKey())
                        .getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    var data = player.getPersistentDataContainer();
    // A repeated pending read or crash after player.dat was saved must never duplicate a grant.
    if (!items.isEmpty() && !proof.available()) return;
    if (!items.isEmpty() && !data.has(key, PersistentDataType.STRING)) {
      if (!giver.give(player, items)) return;
      data.set(key, PersistentDataType.STRING, id.toString());
    }
    var saved =
        items.isEmpty()
            ? CompletableFuture.<Void>completedFuture(null)
            : proof.save(player, key, id.toString());
    var _ =
        saved
            .thenCompose(ignored -> runtime.store().take(id, claim, runtime.time().instant()))
            .whenCompleteAsync(
                (taken, failure) -> {
                  if (failure != null) {
                    runtime
                        .logger()
                        .error(
                            "Seasonal reward {} could not be claimed", claim.rewardKey(), failure);
                  } else if (taken && eligible(recipient)) {
                    announce(player, claim);
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void announce(Player player, SeasonalStore.Claim claim) {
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

  private boolean eligible(Recipient recipient) {
    var player = recipient.player();
    var current = recipients.get(player.getUniqueId());
    return current != null
        && current.refersTo(player)
        && player.isOnline()
        && !player.isDead()
        && runtime.eligible(player)
        && runtime.sealed().sessions().revision(player.getUniqueId()) == recipient.revision();
  }

  /** Retries pending rewards after a world or game-mode transition has restored its inventory. */
  void afterRestore(Player player) {
    runtime.scheduler().runOnMainThreadLater(Duration.ofMillis(50), () -> deliver(player));
  }
}
