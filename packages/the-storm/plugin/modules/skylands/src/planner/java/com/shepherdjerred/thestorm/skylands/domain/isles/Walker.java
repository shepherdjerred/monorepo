package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayDeque;
import java.util.Collection;
import java.util.Deque;
import java.util.HashSet;
import java.util.Set;

/** Somebody on foot in the finished world. */
final class Walker {
  private final Scene scene;
  private final Near near;
  private final Set<Long> seen = new HashSet<>();
  private final Deque<Long> todo = new ArrayDeque<>();

  /**
   * @param near the columns they may go to
   */
  Walker(Scene scene, Near near) {
    this.scene = scene;
    this.near = near;
  }

  @FunctionalInterface
  interface Near {
    boolean at(int x, int z);
  }

  private void start(Collection<Long> from) {
    seen.clear();
    seen.addAll(from);
    todo.addAll(from);
  }

  // ---- walking ------------------------------------------------------------------------------

  /** Everything within reach without a single jump. */
  Set<Long> walk(long from) {
    start(Set.of(from));
    while (!todo.isEmpty()) {
      var at = Cells.spot(todo.remove());
      for (var k = 0; k < 4; k++) {
        var x = at.x() + Turn.dx(k);
        var z = at.z() + Turn.dz(k);
        if (near.at(x, z)) walk(at, x, z);
      }
    }
    return Set.copyOf(seen);
  }

  private void walk(Spot from, int x, int z) {
    var feet = scene.stand(from.x(), from.y(), from.z());
    for (var y = from.y() + 1; y >= from.y() - 1; y--) {
      var next = scene.stand(x, y, z);
      if (next == Scene.NOWHERE) continue;
      if (Math.abs(next - feet) <= 1) go(x, y, z);
      return;
    }
  }

  private void go(int x, int y, int z) {
    var key = Cells.key(x, y, z);
    if (seen.add(key)) todo.add(key);
  }

  // ---- jumping and climbing -----------------------------------------------------------------

  /**
   * How somebody gets about.
   *
   * @param drop how far they may fall
   * @param ledge below this height they only climb or walk level, and do not jump
   */
  record Gait(int drop, int ledge) {}

  /** Everything within reach on foot, with jumps and vines. */
  Set<Long> spread(Collection<Long> from, Gait gait) {
    start(from);
    while (!todo.isEmpty()) {
      var at = Cells.spot(todo.remove());
      var climbing = climbs(at.x(), at.y(), at.z());
      if (climbing) {
        enter(at.x(), at.y() - 1, at.z());
        enter(at.x(), at.y() + 1, at.z());
      }
      var jump = climbing || at.y() >= gait.ledge() ? 2 : 1;
      for (var k = 0; k < 4; k++) {
        var x = at.x() + Turn.dx(k);
        var z = at.z() + Turn.dz(k);
        if (!near.at(x, z)) continue;
        if (climbs(x, at.y(), z)) enter(x, at.y(), z);
        step(at, x, z, new Stride(gait.drop(), jump));
      }
    }
    return Set.copyOf(seen);
  }

  /**
   * @param jump highest step up, in half blocks
   */
  private record Stride(int drop, int jump) {}

  private void step(Spot from, int x, int z, Stride stride) {
    var feet = scene.stand(from.x(), from.y(), from.z());
    for (var y = from.y() + 1; y >= from.y() - stride.drop(); y--) {
      var next = scene.stand(x, y, z);
      if (next == Scene.NOWHERE) continue;
      var rise = next - (feet == Scene.NOWHERE ? 2 * from.y() : feet);
      var head = rise > 0 && scene.tall(from.x(), from.y() + 2, from.z()) > 0;
      if (rise <= stride.jump() && !head) go(x, y, z);
      return;
    }
  }

  private void enter(int x, int y, int z) {
    if (scene.stands(x, y, z) || climbs(x, y, z)) go(x, y, z);
  }

  private boolean climbs(int x, int y, int z) {
    var b = scene.get(x, y, z);
    var hold = b != null && (b.startsWith("vine") || b.startsWith("ladder"));
    return hold && scene.tall(x, y + 1, z) == 0;
  }
}
