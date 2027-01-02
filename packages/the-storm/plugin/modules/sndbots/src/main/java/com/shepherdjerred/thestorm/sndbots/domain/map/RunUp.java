package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;

/** The ground a sprint leap starts from: two blocks of it, clear and whole, behind the takeoff. */
final class RunUp {
  private final Sweep ground;

  /**
   * @param halfSteps how many half blocks below its cell's floor the body's feet are
   */
  RunUp(int dx, int dz, int halfSteps) {
    var direction = new Vec3(dx, 0, dz).normalized();
    var takeoff = takeoff(direction, halfSteps);
    var needs = new Sweep.Builder();
    for (var distance = 0.0; distance <= LaunchData.RUN_UP; distance += 0.2) {
      var point = takeoff.minus(direction.scale(distance));
      needs.supported(point).body(point);
    }
    ground = needs.build();
  }

  static Vec3 takeoff(Vec3 direction, int halfSteps) {
    return new Vec3(0.5, -0.5 * halfSteps, 0.5).plus(direction.scale(LaunchData.TAKEOFF_OFFSET));
  }

  boolean clear(Footing footing, int x, int y, int z) {
    return ground.passes(footing, x, y, z);
  }
}
