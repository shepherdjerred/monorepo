package com.shepherdjerred.thestorm.mobs.adapter.paper;

import static java.util.Objects.requireNonNull;

import java.util.ArrayDeque;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Location;

/** Cooldowns stay spent even if a target switches or a warning is interrupted. */
final class CombatCooldowns {
  private static final long SHARED_MILLIS = 8_000;
  private static final double SHARED_RADIUS_SQUARED = 12 * 12;

  enum Tier {
    REACTION(12_000),
    SPECIAL(24_000);

    private final long cooldownMillis;

    Tier(long cooldownMillis) {
      this.cooldownMillis = cooldownMillis;
    }
  }

  record Attempt(UUID mob, UUID target, Location at, long now) {}

  static final class Engagement {
    private static final long OPENING_MILLIS = 5_000;
    private static final long RECENT_DAMAGE_MILLIS = 8_000;
    private final long beganAt;
    private long lastDamageAt;

    Engagement(long beganAt) {
      this.beganAt = beganAt;
      lastDamageAt = beganAt - RECENT_DAMAGE_MILLIS - 1;
    }

    void damaged(long now) {
      lastDamageAt = now;
    }

    boolean ready(long now) {
      return now - beganAt >= OPENING_MILLIS && now - lastDamageAt <= RECENT_DAMAGE_MILLIS;
    }
  }

  private record Start(UUID target, Location at, long readyAt) {
    boolean covers(Attempt attempt) {
      return target.equals(attempt.target())
          || (at.getWorld().equals(attempt.at().getWorld())
              && at.distanceSquared(attempt.at()) <= SHARED_RADIUS_SQUARED);
    }
  }

  private final Map<Tier, Map<UUID, Long>> moves = new EnumMap<>(Tier.class);
  private final ArrayDeque<Start> starts = new ArrayDeque<>();
  private final Map<UUID, Long> effects = new HashMap<>();

  CombatCooldowns() {
    for (var tier : Tier.values()) moves.put(tier, new HashMap<>());
  }

  boolean available(Attempt attempt, Tier tier) {
    return requireNonNull(moves.get(tier)).getOrDefault(attempt.mob(), Long.MIN_VALUE)
            <= attempt.now()
        && starts.stream()
            .noneMatch(start -> start.readyAt() > attempt.now() && start.covers(attempt));
  }

  void spend(Attempt attempt, Tier tier) {
    requireNonNull(moves.get(tier)).put(attempt.mob(), attempt.now() + tier.cooldownMillis);
    starts.addLast(new Start(attempt.target(), attempt.at(), attempt.now() + SHARED_MILLIS));
  }

  boolean claimEffect(UUID player, long now) {
    if (effects.getOrDefault(player, Long.MIN_VALUE) > now) return false;
    effects.put(player, now + SHARED_MILLIS);
    return true;
  }

  void prune(long now) {
    starts.removeIf(start -> start.readyAt() <= now);
    effects.values().removeIf(readyAt -> readyAt <= now);
    moves.values().forEach(tier -> tier.values().removeIf(readyAt -> readyAt <= now));
  }
}
