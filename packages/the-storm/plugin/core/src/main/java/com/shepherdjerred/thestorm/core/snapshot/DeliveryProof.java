package com.shepherdjerred.thestorm.core.snapshot;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.time.Duration;
import java.util.HashMap;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;

/** Confirm tagged inventory changes on disk before retiring a durable obligation. */
@FunctionalInterface
public interface DeliveryProof {
  CompletableFuture<Void> save(Player player, NamespacedKey key, String expected);

  default boolean available() {
    return true;
  }

  /** Main-thread entry and completion. Block transfers until the receipt is durable. */
  static DeliveryProof paced(ModuleContext context) {
    if (!context.services().require(SavedPlayerData.class).available()) {
      return new DeliveryProof() {
        @Override
        public boolean available() {
          return false;
        }

        @Override
        public CompletableFuture<Void> save(Player player, NamespacedKey key, String expected) {
          return CompletableFuture.failedFuture(
              new IllegalStateException("Player file verification unavailable"));
        }
      };
    }
    var pending = new HashMap<UUID, Integer>();
    var sessions = context.services().require(SealedWorlds.class).sessions();
    sessions.registerOperation(pending::containsKey);
    sessions.registerFreeze(pending::containsKey);
    return (player, key, expected) -> {
      var id = player.getUniqueId();
      var done = new CompletableFuture<Void>();
      pending.merge(id, 1, Integer::sum);
      var check = new Check(player, key, expected, done);
      check.attempt(context);
      return done.whenComplete((ignored, failure) ->
          pending.computeIfPresent(id, (_, count) -> count == 1 ? null : count - 1));
    };
  }

  record Check(Player player, NamespacedKey key, String expected, CompletableFuture<Void> done) {
    private void attempt(ModuleContext context) {
      var saved = context.services().require(SavedPlayerData.class);
      var id = player.getUniqueId();
      var _ =
          CompletableFuture.completedFuture(player)
              .thenCompose(saved::save)
              .thenCompose(ignored -> saved.marker(id, key))
              .whenCompleteAsync(
                  (found, failure) -> {
                    if (failure == null
                        && found != null
                        && found.filter(expected::equals).isPresent()) {
                      done.complete(null);
                    } else if (player.isOnline() && saved.available()) {
                      context
                          .logger()
                          .warn("Waiting for saved delivery receipt {} for {}", key, id);
                      context
                          .scheduler()
                          .runOnMainThreadLater(Duration.ofSeconds(1), () -> attempt(context));
                    } else {
                      done.completeExceptionally(
                          new IllegalStateException("Unverified player receipt " + key, failure));
                    }
                  },
                  context.scheduler().mainThread());
    }
  }
}
