package com.shepherdjerred.thestorm.shards.domain;

import com.shepherdjerred.thestorm.shards.domain.DropOutcome.Dropped;
import com.shepherdjerred.thestorm.shards.domain.DropOutcome.Nothing;
import com.shepherdjerred.thestorm.shards.domain.DropOutcome.Reason;
import java.util.Set;
import java.util.random.RandomGenerator;

/** Decides whether a mob kill or a block break drops Storm Shards. */
public final class ShardDrops {

  private final DropsConfig config;
  private final Set<String> excludedSpawnReasons;

  public ShardDrops(DropsConfig config) {
    this.config = config;
    this.excludedSpawnReasons = Set.copyOf(config.excludedSpawnReasons());
  }

  /** Whether blocks of {@code material} can drop shards, so their placement must be tracked. */
  public boolean isBlockSource(String material) {
    return config.blocks().containsKey(material);
  }

  /** Whether mobs of {@code entityType} can drop shards. */
  public boolean isMobSource(String entityType) {
    return config.mobs().containsKey(entityType);
  }

  /** Whether this origin disqualifies a mob and every entity transformed from it. */
  public boolean isExcludedSpawnReason(String reason) {
    return excludedSpawnReasons.contains(reason);
  }

  public DropOutcome evaluate(MobKill kill, RandomGenerator random) {
    var rate = config.worlds().get(kill.world());
    if (rate == null) {
      return new Nothing(Reason.WORLD_EXCLUDED);
    }
    var rule = config.mobs().get(kill.entityType());
    if (rule == null) {
      return new Nothing(Reason.NOT_A_SOURCE);
    }
    if (!kill.killedByPlayer()) {
      return new Nothing(Reason.NOT_KILLED_BY_PLAYER);
    }
    if (excludedSpawnReasons.contains(kill.spawnReason())) {
      return new Nothing(Reason.ARTIFICIAL_SPAWN);
    }
    return roll(rule.times(rate), random);
  }

  public DropOutcome evaluate(BlockBreak broken, RandomGenerator random) {
    var rate = config.worlds().get(broken.world());
    if (rate == null) {
      return new Nothing(Reason.WORLD_EXCLUDED);
    }
    var rule = config.blocks().get(broken.material());
    if (rule == null) {
      return new Nothing(Reason.NOT_A_SOURCE);
    }
    if (!broken.dropsItems()) {
      return new Nothing(Reason.NO_ITEM_DROPS);
    }
    if (broken.placedByPlayer()) {
      return new Nothing(Reason.PLACED_BY_PLAYER);
    }
    if (broken.silkTouch()) {
      return new Nothing(Reason.SILK_TOUCH);
    }
    return roll(rule.times(rate), random);
  }

  private static DropOutcome roll(DropRule rule, RandomGenerator random) {
    var amount = rule.roll(random);
    return amount.isPresent() ? new Dropped(amount.getAsInt()) : new Nothing(Reason.UNLUCKY);
  }
}
