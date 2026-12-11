package com.shepherdjerred.thestorm.spells.domain.lasting;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Timed buffs that hook into damage: what a creature's buffs do to a hit it takes or deals. The
 * adapter describes each damage event as a {@link Hit}, applies the returned {@link Resolution}'s
 * damage before the event settles, and only once the event was not cancelled runs its reactions and
 * {@link #commit commits} it. Main thread only; time is passed in.
 *
 * <p>A hit made by a reaction (a reflected blow) never reacts again, so two buffed creatures cannot
 * bounce damage back and forth.
 *
 * <p>New hooks slot into {@link Hook} and {@link #resolve}: a one-shot bonus on the next melee hit
 * is returned in {@link Resolution#consumed()}; redirecting a share of damage lowers {@link
 * Resolution#damage()} and adds a reaction against the linked creature; preventing a lethal hit
 * caps the damage (the hit then carries the victim's health) and is consumed; accumulating damage
 * re-{@link #grant grants} the buff with its tally and bursts from {@link #expire}.
 */
public final class Buffs {

  /** What a buff does. */
  public sealed interface Hook {

    /**
     * The holder is hit in melee: the attacker takes {@code damage} and burns for {@code fireTicks}
     * (Thornskin, Flame Wreath).
     */
    record Reflect(double damage, int fireTicks) implements Hook {
      public Reflect {
        if (damage < 0 || fireTicks < 0 || (damage == 0 && fireTicks == 0)) {
          throw new IllegalArgumentException("a reflect needs damage or fire: " + damage);
        }
      }
    }

    /** The holder's melee hits set their victim alight for {@code fireTicks} (Flame Wreath). */
    record Ignite(int fireTicks) implements Hook {
      public Ignite {
        if (fireTicks <= 0) {
          throw new IllegalArgumentException("an ignite needs fire: " + fireTicks);
        }
      }
    }

    /**
     * The holder takes {@code multiplier} times the damage from every source (Hex). Several do not
     * stack: the strongest counts.
     */
    record Vulnerable(double multiplier) implements Hook {
      public Vulnerable {
        if (!(multiplier > 0)) {
          throw new IllegalArgumentException("a multiplier must be positive: " + multiplier);
        }
      }
    }

    // Spells batch 4

    /** Projectiles aimed at the holder glance away (Repel); see {@link Buffs#deflects}. */
    record Deflect() implements Hook {}

    /**
     * The holder's next melee hit arcs to {@code arcs} more hostile monsters within {@code
     * jumpRange} of each other, each taking {@code damage}; the buff is then spent (Overcharge).
     */
    record Overcharge(int arcs, double damage, double jumpRange) implements Hook {
      public Overcharge {
        if (arcs < 1 || !(damage > 0) || !(jumpRange > 0)) {
          throw new IllegalArgumentException("an overcharge needs arcs, damage and reach");
        }
      }
    }

    /**
     * {@code fraction} of the damage the holder takes passes to {@code linked} instead (Soul Link).
     */
    record Share(UUID linked, double fraction) implements Hook {
      public Share {
        if (!(fraction > 0) || fraction > 1) {
          throw new IllegalArgumentException("a share must be in (0, 1]: " + fraction);
        }
      }
    }
  }

  /**
   * One buff.
   *
   * @param holder the creature carrying it
   * @param caster who cast it, on whose behalf its reactions act
   * @param spell the spell's id; a holder has at most one buff per spell, and casting again
   *     replaces it
   * @param hooks what it does
   * @param until when it ends
   */
  public record Buff(UUID holder, UUID caster, String spell, List<Hook> hooks, Instant until) {
    public Buff {
      if (hooks.isEmpty()) {
        throw new IllegalArgumentException("a buff needs at least one hook");
      }
      hooks = List.copyOf(hooks);
    }
  }

  /**
   * A damage event as the buffs see it.
   *
   * @param victim who is hurt
   * @param attacker the creature that struck, if any
   * @param damage the damage before buffs
   * @param melee whether it was a melee blow (not a projectile, spell or the world)
   * @param reaction whether a buff's reaction dealt it
   */
  public record Hit(
      UUID victim, Optional<UUID> attacker, double damage, boolean melee, boolean reaction) {}

  /** Something a buff does in answer to a hit, once the hit has landed. */
  public sealed interface Reaction {

    /** The buff's {@code caster} hurts {@code target} (the attacker) and sets it alight. */
    record Retaliate(UUID caster, UUID target, double damage, int fireTicks) implements Reaction {}

    /** The buff's {@code caster} sets {@code target} (the victim of a melee hit) alight. */
    record Ignite(UUID caster, UUID target, int fireTicks) implements Reaction {}

    // Spells batch 4

    /**
     * The buff's {@code caster} arcs lightning from {@code from} (the victim of their melee hit) to
     * up to {@code arcs} more hostile monsters, each jump at most {@code jumpRange}.
     */
    record Arc(UUID caster, UUID from, int arcs, double damage, double jumpRange)
        implements Reaction {}

    /** The buff's {@code caster} passes {@code damage} the holder was spared to {@code target}. */
    record Redirect(UUID caster, UUID target, double damage) implements Reaction {}
  }

  /**
   * What the buffs make of a hit.
   *
   * @param damage the damage to deal instead
   * @param reactions what to do once the hit has landed
   * @param consumed one-shot buffs the hit uses up, removed by {@link #commit}
   */
  public record Resolution(double damage, List<Reaction> reactions, List<Buff> consumed) {
    public Resolution {
      reactions = List.copyOf(reactions);
      consumed = List.copyOf(consumed);
    }

    /** True when the buffs change nothing about the hit. */
    public boolean inert(double original) {
      return Double.compare(damage, original) == 0 && reactions.isEmpty() && consumed.isEmpty();
    }
  }

  private record Key(UUID holder, String spell) {}

  private final Map<Key, Buff> buffs = new LinkedHashMap<>();

  /** Gives {@code buff} to its holder, replacing their earlier buff from the same spell. */
  public void grant(Buff buff) {
    buffs.put(new Key(buff.holder(), buff.spell()), buff);
  }

  /** {@code holder}'s buffs still running at {@code now}. */
  public List<Buff> active(UUID holder, Instant now) {
    return buffs.values().stream()
        .filter(buff -> buff.holder().equals(holder) && buff.until().isAfter(now))
        .toList();
  }

  /** True while {@code holder} carries a running buff from {@code spell}. */
  public boolean has(UUID holder, String spell, Instant now) {
    var buff = buffs.get(new Key(holder, spell));
    return buff != null && buff.until().isAfter(now);
  }

  /** What {@code hit} becomes under the victim's and attacker's buffs at {@code now}. */
  public Resolution resolve(Hit hit, Instant now) {
    var victimBuffs = active(hit.victim(), now);
    var multiplier =
        hooks(victimBuffs, Hook.Vulnerable.class).stream()
            .mapToDouble(Hook.Vulnerable::multiplier)
            .max()
            .orElse(1);
    var reactions = new ArrayList<Reaction>();
    if (hit.melee() && !hit.reaction() && hit.attacker().isPresent()) {
      var attacker = hit.attacker().get();
      reactions.addAll(retaliations(victimBuffs, attacker));
      reactions.addAll(ignitions(active(attacker, now), hit.victim()));
    }
    // Spells batch 4
    var rebound =
        Rebounds.of(
            hit,
            hit.damage() * multiplier,
            victimBuffs,
            hit.attacker().map(attacker -> active(attacker, now)).orElseGet(List::of));
    reactions.addAll(rebound.reactions());
    return new Resolution(rebound.damage(), reactions, rebound.consumed());
  }

  /** The victim's reflecting buffs, each answering {@code attacker}. */
  private static List<Reaction> retaliations(List<Buff> victimBuffs, UUID attacker) {
    var reactions = new ArrayList<Reaction>();
    for (var buff : victimBuffs) {
      for (var hook : buff.hooks()) {
        if (hook instanceof Hook.Reflect(var damage, var fireTicks)) {
          reactions.add(new Reaction.Retaliate(buff.caster(), attacker, damage, fireTicks));
        }
      }
    }
    return reactions;
  }

  /** The attacker's igniting buffs, each setting {@code victim} alight. */
  private static List<Reaction> ignitions(List<Buff> attackerBuffs, UUID victim) {
    var reactions = new ArrayList<Reaction>();
    for (var buff : attackerBuffs) {
      for (var hook : buff.hooks()) {
        if (hook instanceof Hook.Ignite(var fireTicks)) {
          reactions.add(new Reaction.Ignite(buff.caster(), victim, fireTicks));
        }
      }
    }
    return reactions;
  }

  /** Removes the buffs {@code resolution} used up; call once its hit has landed. */
  public void commit(Resolution resolution) {
    resolution.consumed().forEach(buff -> buffs.remove(new Key(buff.holder(), buff.spell())));
  }

  /** Removes and returns every buff that has run out by {@code now}. */
  public List<Buff> expire(Instant now) {
    var expired = new ArrayList<Buff>();
    var entries = buffs.values().iterator();
    while (entries.hasNext()) {
      var buff = entries.next();
      if (!buff.until().isAfter(now)) {
        expired.add(buff);
        entries.remove();
      }
    }
    return expired;
  }

  /** Removes and returns every buff {@code holder} carries: they left, died or changed worlds. */
  public List<Buff> clear(UUID holder) {
    var cleared = new ArrayList<Buff>();
    var entries = buffs.values().iterator();
    while (entries.hasNext()) {
      var buff = entries.next();
      if (buff.holder().equals(holder)) {
        cleared.add(buff);
        entries.remove();
      }
    }
    return cleared;
  }

  /** Everyone carrying a buff, running or not yet expired by a sweep. */
  public Set<UUID> holders() {
    var holders = new LinkedHashSet<UUID>();
    buffs.keySet().forEach(key -> holders.add(key.holder()));
    return holders;
  }

  /** Drops every buff, at shutdown. */
  public void clearAll() {
    buffs.clear();
  }

  // Spells batch 4

  /** True while {@code holder} carries a buff that turns projectiles away (Repel). */
  public boolean deflects(UUID holder, Instant now) {
    return Rebounds.deflects(active(holder, now));
  }

  /** Removes {@code holder}'s buff from {@code spell}; true if it had one. */
  public boolean revoke(UUID holder, String spell) {
    return buffs.remove(new Key(holder, spell)) != null;
  }

  private static <H extends Hook> List<H> hooks(List<Buff> from, Class<H> type) {
    return from.stream()
        .flatMap(buff -> buff.hooks().stream())
        .filter(type::isInstance)
        .map(type::cast)
        .toList();
  }
}
