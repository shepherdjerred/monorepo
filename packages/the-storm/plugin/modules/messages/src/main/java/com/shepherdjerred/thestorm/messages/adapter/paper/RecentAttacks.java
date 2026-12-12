package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.messages.domain.DeathFacts.Sequence;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;

/** Short-lived combat facts for human players. Holds no player, entity or world references. */
final class RecentAttacks {
  private static final int CAPACITY = 8;
  private static final Duration WINDOW = Duration.ofSeconds(10);
  private final Map<UUID, ArrayDeque<Attack>> byVictim = new HashMap<>();

  record Attack(UUID actor, Component name, Sequence sequence, Instant time, int tick) {}

  void record(UUID victim, Attack attack) {
    var entries = byVictim.computeIfAbsent(victim, ignored -> new ArrayDeque<>());
    entries.removeIf(entry -> expired(entry, attack.time()));
    if (entries.size() >= CAPACITY) {
      entries.removeFirst();
    }
    entries.addLast(attack);
  }

  /** Paper can report both damage and knockback for a single arrow or melee strike. */
  Optional<Attack> endLife(UUID victim, Instant now) {
    var entries = byVictim.remove(victim);
    if (entries == null || entries.isEmpty()) {
      return Optional.empty();
    }
    var last = entries.getLast();
    if (expired(last, now)) {
      return Optional.empty();
    }
    var best = last;
    var iter = entries.descendingIterator();
    while (iter.hasNext()) {
      var entry = iter.next();
      if (entry.tick() != last.tick() || !entry.actor().equals(last.actor())) {
        break;
      }
      if (entry.sequence() == Sequence.SHOT) {
        return Optional.of(entry);
      }
      if (entry.sequence() == Sequence.KNOCKED) {
        best = entry;
      }
    }
    return Optional.of(best);
  }

  void clear(UUID victim) {
    byVictim.remove(victim);
  }

  private static boolean expired(Attack attack, Instant now) {
    return !now.isBefore(attack.time().plus(WINDOW));
  }
}
