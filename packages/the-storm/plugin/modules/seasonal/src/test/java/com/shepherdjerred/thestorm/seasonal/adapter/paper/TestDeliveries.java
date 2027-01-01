package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import org.bukkit.persistence.PersistentDataType;

final class TestDeliveries {
  private TestDeliveries() {}

  static Deliveries create(SeasonalRuntime runtime, RewardGiver giver) {
    return new Deliveries(
        runtime,
        giver,
        Optional.empty(),
        (player, key, value) ->
            CompletableFuture.completedFuture(player)
                .thenAccept(saved -> {
                  if (!value.equals(
                      saved.getPersistentDataContainer().get(key, PersistentDataType.STRING))) {
                    throw new IllegalStateException("missing receipt");
                  }
                }));
  }
}
