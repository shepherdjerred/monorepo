package com.shepherdjerred.thestorm.spells.domain.lasting;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Timed zones that pulse: a spell's area that stays for a while and acts on whatever is inside
 * every {@code every} (Static Field, Whirlpool, Cyclone, Gravity Well, Spores, Mist). A zone stands
 * at a fixed point or follows its caster. Each caster has at most one zone per spell; casting again
 * replaces it. Main thread only; time is passed in.
 *
 * @param <A> what the adapter does on each pulse
 */
public final class Zones<A> {

  /** Where a zone is. */
  public sealed interface Anchor {

    /** A zone standing at {@code centre} in {@code world}. */
    record Fixed(String world, Vec3 centre) implements Anchor {}

    /** A zone that moves with its caster. */
    record Following() implements Anchor {}
  }

  /** A caster's zone from one spell. */
  public record Key(UUID owner, String spell) {}

  /**
   * One zone.
   *
   * @param key whose, from which spell
   * @param anchor where it is
   * @param radius how far it reaches, in blocks
   * @param every how often it pulses
   * @param until when it fades; it pulses at most until then
   * @param action what each pulse does
   */
  public record Zone<A>(
      Key key, Anchor anchor, double radius, Duration every, Instant until, A action) {
    public Zone {
      if (!(radius > 0)) {
        throw new IllegalArgumentException("a zone needs a positive radius: " + radius);
      }
      if (every.isNegative() || every.isZero()) {
        throw new IllegalArgumentException("a zone must pulse at a positive interval: " + every);
      }
    }
  }

  /**
   * A pulse that is due.
   *
   * @param zone the zone
   * @param index 0 for the first pulse, then 1, 2, ...
   */
  public record Pulse<A>(Zone<A> zone, int index) {}

  private static final class Entry<A> {
    private final Zone<A> zone;
    private Instant next;
    private int pulses;

    Entry(Zone<A> zone, Instant next) {
      this.zone = zone;
      this.next = next;
    }
  }

  private final Map<Key, Entry<A>> zones = new LinkedHashMap<>();

  /** Opens {@code zone} (replacing its caster's earlier zone from the spell); it pulses at once. */
  public void open(Zone<A> zone, Instant now) {
    zones.put(zone.key(), new Entry<>(zone, now));
  }

  /**
   * The pulses due at {@code now}, in opening order. Faded zones are dropped first. A zone pulses
   * at most once per call: a late tick skips the missed pulses rather than firing them in a burst.
   */
  public List<Pulse<A>> due(Instant now) {
    zones.values().removeIf(entry -> !entry.zone.until().isAfter(now));
    var due = new ArrayList<Pulse<A>>();
    for (var entry : zones.values()) {
      if (!entry.next.isAfter(now)) {
        due.add(new Pulse<>(entry.zone, entry.pulses));
        entry.pulses++;
        var next = entry.next.plus(entry.zone.every());
        entry.next = next.isAfter(now) ? next : now.plus(entry.zone.every());
      }
    }
    return due;
  }

  /** The zones still standing at {@code now}. */
  public List<Zone<A>> active(Instant now) {
    return zones.values().stream()
        .map(entry -> entry.zone)
        .filter(zone -> zone.until().isAfter(now))
        .toList();
  }

  /** Closes one zone; true if it was open. */
  public boolean close(Key key) {
    return zones.remove(key) != null;
  }

  /** Closes and returns every zone {@code owner} cast. */
  public List<Zone<A>> closeOwnedBy(UUID owner) {
    var closed = new ArrayList<Zone<A>>();
    var entries = zones.values().iterator();
    while (entries.hasNext()) {
      var entry = entries.next();
      if (entry.zone.key().owner().equals(owner)) {
        closed.add(entry.zone);
        entries.remove();
      }
    }
    return closed;
  }

  /** Closes every zone, at shutdown. */
  public void clear() {
    zones.clear();
  }

  /** How many zones are open, faded or not. */
  public int size() {
    return zones.size();
  }
}
