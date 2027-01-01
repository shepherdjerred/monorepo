package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** Preserve survival timers across logouts and retain at most one duel life per online player. */
final class AbilityCooldowns {
  private record DuelCooldowns(long life, Map<Skill, Instant> timers) {}

  private final SkillRuntime runtime;
  private final Map<UUID, Map<Skill, Instant>> cooldowns = new HashMap<>();
  private final Map<UUID, DuelCooldowns> duelCooldowns = new HashMap<>();

  AbilityCooldowns(SkillRuntime runtime) {
    this.runtime = runtime;
    runtime.addQuitHook(player -> duelCooldowns.remove(player.getUniqueId()));
  }

  void start(UUID player, Skill skill, Instant until) {
    timers(player).put(skill, until);
  }

  private Map<Skill, Instant> timers(UUID id) {
    var life = runtime.arenas.duel(id);
    if (life.isEmpty()) {
      return cooldowns.computeIfAbsent(id, _ -> new EnumMap<>(Skill.class));
    }
    var number = life.orElseThrow().life();
    return duelCooldowns
        .compute(
            id,
            (_, previous) ->
                previous != null && previous.life() == number
                    ? previous
                    : new DuelCooldowns(number, new EnumMap<>(Skill.class)))
        .timers();
  }

  long remainingSeconds(UUID playerId, Skill skill) {
    var endsAt = timers(playerId).get(skill);
    if (endsAt == null) {
      return 0;
    }
    var now = runtime.context().time().instant();
    if (!now.isBefore(endsAt)) {
      return 0;
    }
    return Math.max(1L, Duration.between(now, endsAt).toSeconds());
  }
}
