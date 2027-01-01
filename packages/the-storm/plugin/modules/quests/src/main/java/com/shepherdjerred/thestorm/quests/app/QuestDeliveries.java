package com.shepherdjerred.thestorm.quests.app;

import com.shepherdjerred.thestorm.quests.app.QuestStore.PendingWorld;
import com.shepherdjerred.thestorm.quests.app.QuestStore.Status;
import com.shepherdjerred.thestorm.quests.domain.QuestsCopy;
import com.shepherdjerred.thestorm.quests.domain.engine.Effect;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Serialize claims by UUID across reconnects. Only proven untouched claims may be released. */
final class QuestDeliveries {
  private final Set<UUID> delivering = new HashSet<>();
  private final Set<UUID> deliveryRequested = new HashSet<>();
  private final QuestService.Wiring wiring;
  private final Notices notices;
  private final QuestService service;

  QuestDeliveries(QuestService.Wiring wiring, Notices notices, QuestService service) {
    this.wiring = wiring;
    this.notices = notices;
    this.service = service;
  }

  boolean busy(UUID player) {
    return delivering.contains(player);
  }

  /** Replays committed world actions in order, stopping at the first action that cannot run. */
  void deliverPending(UUID player) {
    if (wiring.world().facts(player).isEmpty()) {
      return;
    }
    if (!delivering.add(player)) {
      deliveryRequested.add(player);
      return;
    }
    var _ =
        wiring
            .store()
            .pending(player)
            .whenCompleteAsync(
                (pending, failure) -> {
                  if (failure != null) {
                    wiring
                        .logger()
                        .error("Could not load pending quest actions for {}", player, failure);
                    finishDelivery(player);
                  } else {
                    deliverNext(player, pending, 0);
                  }
                },
                wiring.mainThread());
  }

  private void deliverNext(UUID player, List<PendingWorld> pending, int index) {
    if (index >= pending.size() || wiring.world().facts(player).isEmpty()) {
      finishDelivery(player);
      return;
    }
    var effect = pending.get(index);
    if (effect.status() == Status.IN_DOUBT) {
      if (effect.ledgerBacked() || wiring.world().hasReceipt(player, effect.id())) {
        deliverClaimed(player, pending, index);
      } else {
        wiring
            .logger()
            .error(
                "Quest action {} for {} is IN_DOUBT; reconcile before replay", effect.id(), player);
        wiring.world().send(player, Notices.error(QuestsCopy.noticeRewardReviewBlocked()));
        finishDelivery(player);
      }
      return;
    }
    var _ =
        wiring
            .store()
            .claim(effect.id())
            .whenCompleteAsync(
                (claimed, failure) -> {
                  if (failure != null || !Boolean.TRUE.equals(claimed)) {
                    wiring.logger().error("Could not claim quest action {}", effect.id(), failure);
                    finishDelivery(player);
                    return;
                  }
                  if (wiring.world().facts(player).isEmpty()) {
                    releaseUntouched(player, effect);
                    return;
                  }
                  deliverClaimed(player, pending, index);
                },
                wiring.mainThread());
  }

  private void releaseUntouched(UUID player, PendingWorld effect) {
    var _ =
        wiring
            .store()
            .retry(player, effect.id())
            .whenCompleteAsync(
                (released, error) -> {
                  if (error != null || !Boolean.TRUE.equals(released))
                    wiring
                        .logger()
                        .error("Could not release unapplied quest action {}", effect.id(), error);
                  finishDelivery(player);
                },
                wiring.mainThread());
  }

  private void deliverClaimed(UUID player, List<PendingWorld> pending, int index) {
    var effect = pending.get(index);
    var runner = new EffectRunner(player, wiring, notices, service);
    var _ =
        CompletableFuture.completedFuture(effect)
            .thenCompose(action -> runner.world(action.id(), action.quest(), action.action()))
            .whenCompleteAsync(
                (success, failure) -> {
                  if (failure == null
                      && Boolean.FALSE.equals(success)
                      && effect.inventoryAction()) {
                    releaseUntouched(player, effect);
                    return;
                  }
                  if (failure != null || !Boolean.TRUE.equals(success)) {
                    if (failure != null) {
                      wiring.logger().error("Quest action {} failed", effect.id(), failure);
                    }
                    wiring.world().send(player, Notices.error(QuestsCopy.noticeRewardReview()));
                    finishDelivery(player);
                    return;
                  }
                  var _ =
                      wiring
                          .store()
                          .acknowledge(effect.id())
                          .whenCompleteAsync(
                              (ignored, ackFailure) -> {
                                if (ackFailure != null) {
                                  wiring
                                      .logger()
                                      .error(
                                          "Could not acknowledge quest action {}",
                                          effect.id(),
                                          ackFailure);
                                  wiring
                                      .world()
                                      .send(player, Notices.error(QuestsCopy.noticeRewardReview()));
                                  finishDelivery(player);
                                  return;
                                }
                                runner.run(
                                    new Effect.World(effect.quest(), effect.action()),
                                    wiring.content().catalog());
                                service.handinResolved(player, effect.id());
                                deliverNext(player, pending, index + 1);
                              },
                              wiring.mainThread());
                },
                wiring.mainThread());
  }

  private void finishDelivery(UUID player) {
    delivering.remove(player);
    if (deliveryRequested.remove(player)) {
      deliverPending(player);
    }
  }
}
