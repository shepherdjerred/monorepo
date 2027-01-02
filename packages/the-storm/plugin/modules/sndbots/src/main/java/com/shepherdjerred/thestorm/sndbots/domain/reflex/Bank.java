package com.shepherdjerred.thestorm.sndbots.domain.reflex;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Optional;
import java.util.function.Predicate;

/** Where a swimmer climbs out of the water. */
public final class Bank {

  private static final double REACH = 1.4;

  private Bank() {}

  /** The first spot a step up and close by on the way to {@code target} that is {@code dry}. */
  public static Optional<Vec3> towards(Vec3 from, Vec3 target, Predicate<Vec3> dry) {
    var heading = target.minus(from).horizontal();
    if (heading.isZero()) return Optional.empty();
    var direction = heading.normalized();
    var height = Math.floor(from.y()) + 1;
    for (var distance = 0.4; distance <= Math.min(REACH, heading.length()); distance += 0.2) {
      var bank = from.plus(direction.scale(distance)).withY(height);
      if (dry.test(bank)) return Optional.of(bank);
    }
    return Optional.empty();
  }
}
