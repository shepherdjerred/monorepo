package com.shepherdjerred.thestorm.core.boss;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

/**
 * When each of a boss's abilities is next ready. An ability first fires one cooldown after the boss
 * spawns, then once per cooldown; a late check fires it once, never several times to catch up.
 *
 * @param abilities the boss's abilities
 * @param cooldowns how long each ability rests, by index
 * @param nextAt when each ability is next ready, by index
 */
public record AbilityClock<A>(List<A> abilities, List<Duration> cooldowns, List<Instant> nextAt) {

  public AbilityClock {
    if (abilities.size() != nextAt.size() || abilities.size() != cooldowns.size()) {
      throw new IllegalArgumentException("every ability needs exactly one cooldown and next time");
    }
    abilities = List.copyOf(abilities);
    cooldowns = List.copyOf(cooldowns);
    nextAt = List.copyOf(nextAt);
  }

  /** A clock for a boss that spawned at {@code now}. */
  public static <A> AbilityClock<A> start(
      List<A> abilities, Function<A, Duration> cooldown, Instant now) {
    var cooldowns = abilities.stream().map(cooldown).toList();
    return new AbilityClock<>(abilities, cooldowns, cooldowns.stream().map(now::plus).toList());
  }

  /** The abilities ready at {@code now}, and the clock with each of them reset. */
  public Fired<A> fire(Instant now) {
    var due = new ArrayList<A>();
    var next = new ArrayList<Instant>(nextAt.size());
    for (var i = 0; i < abilities.size(); i++) {
      if (now.isBefore(nextAt.get(i))) {
        next.add(nextAt.get(i));
      } else {
        due.add(abilities.get(i));
        next.add(now.plus(cooldowns.get(i)));
      }
    }
    return new Fired<>(List.copyOf(due), new AbilityClock<>(abilities, cooldowns, next));
  }

  /**
   * The result of {@link #fire}.
   *
   * @param due the abilities to use now, in definition order
   * @param clock the clock afterwards
   */
  public record Fired<A>(List<A> due, AbilityClock<A> clock) {}
}
