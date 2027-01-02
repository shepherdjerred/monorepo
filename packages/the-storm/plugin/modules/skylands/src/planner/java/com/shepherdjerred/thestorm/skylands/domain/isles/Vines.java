package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;

import java.util.Comparator;
import java.util.List;
import java.util.StringJoiner;
import java.util.function.Predicate;
import org.jspecify.annotations.Nullable;

/**
 * Vines down the face of a beanstalk toward the shelf. They hold on where the trunk bulges and hang
 * free past the hollows, so the strip never breaks.
 */
final class Vines {
  /** Half the width of the strip. */
  private static final double WIDE = 2.8;

  private static final List<String> SIDES = List.of("east", "north", "south", "west");

  private final Stalk stalk;
  private final Model m;

  Vines(Stalk stalk) {
    this.stalk = stalk;
    m = stalk.m;
  }

  void hang() {
    for (var y = (int) stalk.top + 1; y >= stalk.foot() - 1; y--) {
      var c = stalk.axis(y + .5);
      for (var x = fl(c.x()) - 8; x <= c.x() + 8; x++) {
        for (var z = fl(c.z()) - 8; z <= c.z() + 8; z++) {
          if (faces(c, x, z) && m.get(x, y, z) == null && !m.rock(x, y, z)) hang(x, y, z);
        }
      }
    }
  }

  private boolean faces(Vec c, int x, int z) {
    var a = Math.atan2(z + .5 - c.z(), x + .5 - c.x());
    var off = Math.IEEEremainder(a - stalk.facing, 2 * Math.PI);
    return Math.abs(off) * Math.hypot(x + .5 - c.x(), z + .5 - c.z()) <= WIDE;
  }

  private void hang(int x, int y, int z) {
    var b = vine(side -> solid(x, y, z, side));
    var above = m.get(x, y + 1, z);
    if (b == null && vine(above)) b = above;
    if (b == null) return;
    m.set(x, y, z, b);
    stalk.vines.add(Cells.key(x, y, z));
  }

  static boolean vine(@Nullable String state) {
    return state != null && state.startsWith("vine");
  }

  private boolean solid(int x, int y, int z, String side) {
    var k = Turn.COMPASS.indexOf(side);
    return !Shapes.thin(m.get(x + Turn.dx(k), y, z + Turn.dz(k)));
  }

  /** A vine that holds on at some sides, or null when there are none. */
  private static @Nullable String vine(Predicate<String> holds) {
    var faces = new StringJoiner(",", "vine[", "]");
    faces.setEmptyValue("");
    SIDES.stream().filter(holds).forEach(side -> faces.add(side + "=true"));
    var out = faces.toString();
    return out.isEmpty() ? null : out;
  }

  /** Later growth may have taken a hold away: what still holds stays, and the rest goes. */
  void mend() {
    for (var k :
        stalk.vines.stream().sorted(Comparator.comparingInt(Cells::y).reversed()).toList()) {
      var x = Cells.x(k);
      var y = Cells.y(k);
      var z = Cells.z(k);
      var b = m.get(x, y, z);
      if (b == null || !vine(b)) continue;
      var above = m.get(x, y + 1, z);
      var left =
          vine(side ->
              b.contains(side)
                  && (solid(x, y, z, side)
                      || (above != null && vine(above) && above.contains(side))));
      m.set(x, y, z, left == null ? Shapes.AIR : left);
    }
  }
}
