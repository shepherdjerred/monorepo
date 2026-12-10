package com.shepherdjerred.thestorm.spells.domain.lasting;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Strikes that land later: a telegraphed impact after a delay, in one or more waves (Hailstorm;
 * later meteors and quakes). Until its first wave lands a volley is <em>telegraphed</em>, so the
 * adapter can warn whoever stands there. A caster may have several volleys in flight. Main thread
 * only; time is passed in.
 *
 * @param <A> what the adapter does when a wave lands
 */
public final class Volleys<A> {

  /**
   * When the waves of a volley land.
   *
   * @param delay from the cast to the first wave (the telegraph)
   * @param waves how many waves land
   * @param interval between waves
   */
  public record Plan(Duration delay, int waves, Duration interval) {
    public Plan {
      if (delay.isNegative()) {
        throw new IllegalArgumentException("a volley cannot land before it is cast: " + delay);
      }
      if (waves < 1) {
        throw new IllegalArgumentException("a volley needs at least one wave: " + waves);
      }
      if (waves > 1 && (interval.isNegative() || interval.isZero())) {
        throw new IllegalArgumentException("waves need a positive interval: " + interval);
      }
    }

    /** When wave {@code wave} (from 0) of a volley cast at {@code start} lands. */
    public Instant landing(Instant start, int wave) {
      return start.plus(delay).plus(interval.multipliedBy(wave));
    }
  }

  /**
   * One volley in flight.
   *
   * @param owner who cast it
   * @param spell the spell's id
   * @param plan its timing
   * @param start when it was cast
   * @param action what a landing wave does
   */
  public record Volley<A>(UUID owner, String spell, Plan plan, Instant start, A action) {}

  /**
   * A wave landing now.
   *
   * @param volley its volley
   * @param wave 0 for the first wave
   * @param last whether no wave follows it
   */
  public record Landing<A>(Volley<A> volley, int wave, boolean last) {}

  private static final class Entry<A> {
    private final Volley<A> volley;
    private int landed;

    Entry(Volley<A> volley) {
      this.volley = volley;
    }
  }

  private final List<Entry<A>> inFlight = new ArrayList<>();

  /** Sends {@code volley} on its way. */
  public void launch(Volley<A> volley) {
    inFlight.add(new Entry<>(volley));
  }

  /**
   * The waves landing at {@code now}. A volley lands at most one wave per call, so a late tick
   * keeps the waves apart; a volley whose last wave lands is done.
   */
  public List<Landing<A>> due(Instant now) {
    var landing = new ArrayList<Landing<A>>();
    var entries = inFlight.iterator();
    while (entries.hasNext()) {
      var entry = entries.next();
      var plan = entry.volley.plan();
      if (plan.landing(entry.volley.start(), entry.landed).isAfter(now)) {
        continue;
      }
      var last = entry.landed + 1 == plan.waves();
      landing.add(new Landing<>(entry.volley, entry.landed, last));
      entry.landed++;
      if (last) {
        entries.remove();
      }
    }
    return landing;
  }

  /** Volleys whose first wave has not landed yet, to telegraph. */
  public List<Volley<A>> telegraphed() {
    return inFlight.stream().filter(entry -> entry.landed == 0).map(entry -> entry.volley).toList();
  }

  /** Calls off and returns every volley {@code owner} has in flight. */
  public List<Volley<A>> cancelOwnedBy(UUID owner) {
    var cancelled = new ArrayList<Volley<A>>();
    var entries = inFlight.iterator();
    while (entries.hasNext()) {
      var entry = entries.next();
      if (entry.volley.owner().equals(owner)) {
        cancelled.add(entry.volley);
        entries.remove();
      }
    }
    return cancelled;
  }

  /** Calls off every volley, at shutdown. */
  public void clear() {
    inFlight.clear();
  }

  /** How many volleys are in flight. */
  public int size() {
    return inFlight.size();
  }
}
