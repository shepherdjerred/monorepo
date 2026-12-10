package com.shepherdjerred.thestorm.spells.domain.projectile;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;

/**
 * Projectiles held still in the air for a while (Time Stop). Each remembers how it was flying, so
 * the adapter can let it go exactly as it was: same velocity, same gravity, same acceleration. A
 * projectile is held at most once; every way a hold ends returns the holds it removed, so each
 * projectile is released exactly once. The flight is also written to the projectile as a {@link
 * Flight#encode marker}, so one saved by a crash flies on when it loads. Main thread only; time is
 * passed in.
 */
public final class Suspensions {

  /**
   * How a projectile was flying when it was stopped.
   *
   * @param velocity its velocity, in blocks per tick
   * @param gravity whether gravity pulled it
   * @param acceleration a fireball's own push, in blocks per tick; zero for other projectiles
   */
  public record Flight(Vec3 velocity, boolean gravity, Vec3 acceleration) {

    /** This flight as a marker string, for the projectile to carry through a crash. */
    public String encode() {
      return String.format(
          Locale.ROOT, "%s;%s;%s", triple(velocity), gravity ? "1" : "0", triple(acceleration));
    }

    /** The flight a marker string describes, or empty when it is not one {@link #encode} made. */
    public static Optional<Flight> decode(String marker) {
      var parts = marker.split(";", -1);
      if (parts.length != 3 || !(parts[1].equals("0") || parts[1].equals("1"))) {
        return Optional.empty();
      }
      var velocity = parse(parts[0]);
      var acceleration = parse(parts[2]);
      if (velocity.isEmpty() || acceleration.isEmpty()) {
        return Optional.empty();
      }
      return Optional.of(new Flight(velocity.get(), parts[1].equals("1"), acceleration.get()));
    }

    private static String triple(Vec3 vec) {
      return String.format(Locale.ROOT, "%.6f,%.6f,%.6f", vec.x(), vec.y(), vec.z());
    }

    private static Optional<Vec3> parse(String triple) {
      var numbers = triple.split(",", -1);
      if (numbers.length != 3) {
        return Optional.empty();
      }
      try {
        return Optional.of(
            new Vec3(
                Double.parseDouble(numbers[0]),
                Double.parseDouble(numbers[1]),
                Double.parseDouble(numbers[2])));
      } catch (NumberFormatException notANumber) {
        return Optional.empty();
      }
    }
  }

  /**
   * One held projectile.
   *
   * @param projectile its entity id
   * @param caster who stopped it
   * @param flight how it flies once released
   * @param until when it flies on
   */
  public record Hold(UUID projectile, UUID caster, Flight flight, Instant until) {}

  private final Map<UUID, Hold> byProjectile = new LinkedHashMap<>();

  /** Holds a projectile; false (changing nothing) when it is already held. */
  public boolean hold(Hold hold) {
    return byProjectile.putIfAbsent(hold.projectile(), hold) == null;
  }

  /** True while {@code projectile} is held. */
  public boolean holds(UUID projectile) {
    return byProjectile.containsKey(projectile);
  }

  /** True when nothing is held (so listeners can return early). */
  public boolean isEmpty() {
    return byProjectile.isEmpty();
  }

  /** Every hold still tracked. */
  public List<Hold> all() {
    return List.copyOf(byProjectile.values());
  }

  /** Lets {@code projectile} go, returning its hold. */
  public Optional<Hold> release(UUID projectile) {
    return Optional.ofNullable(byProjectile.remove(projectile));
  }

  /** Lets go every projectile held until {@code now}, returning their holds. */
  public List<Hold> expire(Instant now) {
    return removeIf(hold -> !hold.until().isAfter(now));
  }

  /** Lets go every projectile {@code caster} stopped, returning their holds. */
  public List<Hold> releaseCaster(UUID caster) {
    return removeIf(hold -> hold.caster().equals(caster));
  }

  /** Lets go every projectile (shutdown), returning their holds. */
  public List<Hold> releaseAll() {
    return removeIf(hold -> true);
  }

  private List<Hold> removeIf(Predicate<Hold> ends) {
    var ended = new ArrayList<Hold>();
    var entries = byProjectile.values().iterator();
    while (entries.hasNext()) {
      var hold = entries.next();
      if (ends.test(hold)) {
        ended.add(hold);
        entries.remove();
      }
    }
    return ended;
  }
}
