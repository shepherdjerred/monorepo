package com.shepherdjerred.thestorm.spells.domain.projectile;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Spell projectiles in the air. A projectile is tracked from launch until it lands, runs out of
 * time or its chunk unloads; it lands at most once, and only a tracked projectile has any effect.
 * The caster recorded at launch is who the hit is attributed to, whoever deflects it. Main thread
 * only; time is passed in.
 */
public final class Flights {

  private final Map<UUID, Flight> byProjectile = new LinkedHashMap<>();

  /**
   * One projectile in the air.
   *
   * @param projectile the projectile entity's id
   * @param caster who cast it
   * @param kind which spell
   * @param until when it vanishes if it has hit nothing
   */
  public record Flight(UUID projectile, UUID caster, SpellKind kind, Instant until) {}

  /** Starts tracking {@code flight}. */
  public void launch(Flight flight) {
    byProjectile.put(flight.projectile(), flight);
  }

  /** The flight of {@code projectile}, if it is a spell projectile still in the air. */
  public Optional<Flight> of(UUID projectile) {
    return Optional.ofNullable(byProjectile.get(projectile));
  }

  /** Ends {@code projectile}'s flight (it landed or vanished), returning it the first time only. */
  public Optional<Flight> land(UUID projectile) {
    return Optional.ofNullable(byProjectile.remove(projectile));
  }

  /** Ends and returns every flight out of time at {@code now}. */
  public List<Flight> expire(Instant now) {
    var ended = new ArrayList<Flight>();
    var entries = byProjectile.values().iterator();
    while (entries.hasNext()) {
      var flight = entries.next();
      if (!flight.until().isAfter(now)) {
        ended.add(flight);
        entries.remove();
      }
    }
    return ended;
  }

  /** Every flight still in the air. */
  public List<Flight> all() {
    return List.copyOf(byProjectile.values());
  }

  /** Ends and returns every flight (shutdown). */
  public List<Flight> clear() {
    var all = all();
    byProjectile.clear();
    return all;
  }
}
