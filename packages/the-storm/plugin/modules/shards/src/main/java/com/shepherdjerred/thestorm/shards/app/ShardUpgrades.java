package com.shepherdjerred.thestorm.shards.app;

import com.shepherdjerred.thestorm.shards.domain.StormTier;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * Storm altar upgrade notifications. {@link #subscribe} receives only successful upgrades that
 * reached a tier; {@link #subscribeAttempts} receives every attempt including failures and
 * shatters.
 */
public final class ShardUpgrades {

  private final List<Consumer<Upgrade>> listeners = new ArrayList<>();
  private final List<Consumer<Attempt>> attemptListeners = new ArrayList<>();

  public void subscribe(Consumer<Upgrade> listener) {
    listeners.add(listener);
  }

  public void reached(UUID player, int tier) {
    var upgrade = new Upgrade(player, tier);
    List.copyOf(listeners).forEach(listener -> listener.accept(upgrade));
  }

  public void subscribeAttempts(Consumer<Attempt> listener) {
    attemptListeners.add(listener);
  }

  public void recordedAttempt(Attempt attempt) {
    List.copyOf(attemptListeners).forEach(listener -> listener.accept(attempt));
  }

  /** How an altar upgrade attempt resolved. */
  public enum Outcome {
    UPGRADED,
    FAILED,
    SHATTERED
  }

  /**
   * A storm tier an altar upgrade reached.
   *
   * @param player who upgraded
   * @param tier the tier the item reached, from 1 to 5
   */
  public record Upgrade(UUID player, int tier) {

    public Upgrade {
      if (tier < 1 || tier > StormTier.MAX_LEVEL) {
        throw new IllegalArgumentException(
            "storm tier must be 1.." + StormTier.MAX_LEVEL + ": " + tier);
      }
    }
  }

  /**
   * Any resolved storm altar upgrade attempt (upgraded, failed, or shattered).
   *
   * @param player who attempted the upgrade
   * @param itemMaterial Bukkit material name of the item held
   * @param fromTier the item's tier before the attempt (0 to 4)
   * @param toTier the target tier attempted (1 to 5)
   * @param outcome whether the item upgraded, failed, or shattered
   * @param shardsSpent shards consumed by the attempt
   * @param world world name where the altar sits
   */
  public record Attempt(
      UUID player,
      String itemMaterial,
      int fromTier,
      int toTier,
      Outcome outcome,
      int shardsSpent,
      String world) {

    public Attempt {
      if (fromTier < 0 || fromTier >= StormTier.MAX_LEVEL) {
        throw new IllegalArgumentException(
            "fromTier must be 0.." + (StormTier.MAX_LEVEL - 1) + ": " + fromTier);
      }
      if (toTier < 1 || toTier > StormTier.MAX_LEVEL) {
        throw new IllegalArgumentException(
            "toTier must be 1.." + StormTier.MAX_LEVEL + ": " + toTier);
      }
      if (shardsSpent < 0) {
        throw new IllegalArgumentException("shardsSpent cannot be negative: " + shardsSpent);
      }
    }
  }
}
