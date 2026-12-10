package com.shepherdjerred.thestorm.spells.domain.flight;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Players a spell has made fly: true flight (Skyfall) or a projected spirit tethered to its body
 * (Astral Projection). A player has at most one at a time. Each ends at a fixed time with its
 * {@link Grounding} applied; ending early (leaving, dying, changing worlds, shutdown) applies the
 * same grounding. Main thread only; time is passed in.
 */
public final class Soars {

  /** What kind of flight. */
  public enum Kind {
    /** Flying in person; it ends in a glide. */
    FLIGHT,
    /**
     * A spirit floating away from its body, which stays behind; it cannot stray past its tether.
     */
    SPIRIT
  }

  /**
   * One player's spell flight.
   *
   * @param player who flies
   * @param spell the spell's id
   * @param kind flight or spirit
   * @param until when it ends
   * @param grounding what puts the player back afterwards
   * @param body the body left behind (a spirit's), whose loss ends the flight
   * @param tether how far a spirit may stray from where its grounding returns it; unused for flight
   */
  public record Soar(
      UUID player,
      String spell,
      Kind kind,
      Instant until,
      Grounding grounding,
      Optional<UUID> body,
      double tether) {

    public Soar {
      if (kind == Kind.SPIRIT && (grounding.returnTo().isEmpty() || !(tether > 0))) {
        throw new IllegalArgumentException("a spirit needs a body to return to and a tether");
      }
    }

    /**
     * True when the player may be at {@code point} in {@code world}: always for flight, within the
     * tether of the body for a spirit.
     */
    public boolean allows(String world, Vec3 point) {
      return kind == Kind.FLIGHT
          || grounding.returnTo().map(body -> body.within(world, point, tether)).orElse(false);
    }
  }

  private final Map<UUID, Soar> byPlayer = new LinkedHashMap<>();

  /**
   * Starts {@code soar}.
   *
   * @throws IllegalStateException when its player already flies by a spell (a caller's bug: check
   *     {@link #of} first)
   */
  public void start(Soar soar) {
    if (byPlayer.putIfAbsent(soar.player(), soar) != null) {
      throw new IllegalStateException(soar.player() + " already flies by a spell");
    }
  }

  /** {@code player}'s spell flight, if any. */
  public Optional<Soar> of(UUID player) {
    return Optional.ofNullable(byPlayer.get(player));
  }

  /** Ends {@code player}'s flight, returning it the first time only. */
  public Optional<Soar> end(UUID player) {
    return Optional.ofNullable(byPlayer.remove(player));
  }

  /** Ends and returns every flight whose time is up at {@code now}. */
  public List<Soar> expire(Instant now) {
    var expired = byPlayer.values().stream().filter(soar -> !soar.until().isAfter(now)).toList();
    expired.forEach(soar -> byPlayer.remove(soar.player()));
    return expired;
  }

  /** Every flight. */
  public List<Soar> all() {
    return List.copyOf(byPlayer.values());
  }

  /** Ends and returns every flight, at shutdown. */
  public List<Soar> endAll() {
    var all = all();
    byPlayer.clear();
    return all;
  }

  /** True when nobody flies by a spell. */
  public boolean isEmpty() {
    return byPlayer.isEmpty();
  }
}
