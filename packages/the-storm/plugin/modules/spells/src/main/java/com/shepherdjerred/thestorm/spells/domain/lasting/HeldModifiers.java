package com.shepherdjerred.thestorm.spells.domain.lasting;

import com.shepherdjerred.thestorm.spells.domain.cast.Timers;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Attribute modifiers a spell put on a creature for a while (Pixie's scale; later Barkskin's armour
 * and Colossus's size). Every key lives under {@link #NAMESPACE} and starts with {@link #PREFIX},
 * so a modifier left behind by a crash is recognisable and removed when its holder next joins. Main
 * thread only; time is passed in.
 */
public final class HeldModifiers {

  /** The namespace of every spell modifier key. */
  public static final String NAMESPACE = "thestorm";

  /** The start of every spell modifier key's path. */
  public static final String PREFIX = "spell_";

  /**
   * One modifier on one creature.
   *
   * @param holder the creature
   * @param attribute the attribute's key, for example {@code minecraft:scale}
   * @param key the modifier key's path, {@link #PREFIX} and the spell's id
   */
  public record Held(UUID holder, String attribute, String key) {
    public Held {
      if (!key.startsWith(PREFIX)) {
        throw new IllegalArgumentException(
            "a spell modifier key starts with " + PREFIX + ": " + key);
      }
    }
  }

  private final Timers<Held> timers = new Timers<>();

  /** The modifier key path for {@code spell}'s modifiers. */
  public static String keyFor(String spell) {
    return PREFIX + spell;
  }

  /** True for a key a spell modifier uses: a leftover to remove when nothing holds it. */
  public static boolean isSpellKey(String namespace, String path) {
    return NAMESPACE.equals(namespace) && path.startsWith(PREFIX);
  }

  /** Records {@code held} for {@code duration} from {@code now}; holding it again restarts it. */
  public void hold(Held held, Duration duration, Instant now) {
    timers.start(held, duration, now);
  }

  /** True while {@code held} runs. */
  public boolean holds(Held held, Instant now) {
    return timers.running(held, now);
  }

  /** Removes and returns every modifier that has run out by {@code now}. */
  public List<Held> expire(Instant now) {
    return timers.expire(now);
  }

  /** Removes and returns every modifier on {@code holder}, running or not: they left or died. */
  public List<Held> release(UUID holder, Instant now) {
    var released = timers.keys().stream().filter(held -> held.holder().equals(holder)).toList();
    released.forEach(held -> timers.stop(held, now));
    return released;
  }

  /** Removes and returns every modifier, at shutdown. */
  public List<Held> releaseAll(Instant now) {
    var released = timers.keys();
    released.forEach(held -> timers.stop(held, now));
    return released;
  }

  /** Every creature holding a modifier. */
  public List<UUID> holders() {
    return timers.keys().stream().map(Held::holder).distinct().toList();
  }
}
