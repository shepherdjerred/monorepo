package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Villages.Lot;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.OptionalInt;
import java.util.Random;
import org.jspecify.annotations.Nullable;

/** Lays out a village: a level square, and lots on the sloping ground around it. */
final class VillagePlanner {
  private static final int TRIES = 500;
  private static final int MOST = 9;
  private static final int LEAST = 6;

  /** Steepest ground a lot may be cut into. */
  private static final int SLOPE = 6;

  /** Between a lot and a road that is there already. The road finder keeps this distance too. */
  private static final int CLEAR = 5;

  private final Draft draft;

  VillagePlanner(Draft draft) {
    this.draft = draft;
  }

  /** False when there is no room. Every column of the reserve must be land. */
  boolean settle(Site s) {
    var i = s.host();
    if (paved(s.x(), s.z(), Villages.SQUARE) || !dry(s, 6) || !dry(s, 1)) return false;
    var mine = i.plots.size();
    i.plots.add(Draft.plot(s.line().from(), Villages.SQUARE, 9, 8));
    var dice = new Random(s.seed());
    var out = new ArrayList<Lot>();
    for (var t = 0; t < TRIES && out.size() < MOST; t++) {
      var lot = lot(s, out, half(out.size(), t), dice);
      if (lot == null) continue;
      out.add(lot);
      i.plots.add(
          new Plot(
              lot.at(), lot.half(), new Plot.Edge(1.5, 5), new Plot.Rock(8, OptionalInt.empty())));
    }
    if (out.size() < LEAST) {
      while (i.plots.size() > mine) i.plots.removeLast();
      return false;
    }
    out.sort(Comparator.comparingDouble(o -> Math.hypot(o.at().x() - s.x(), o.at().z() - s.z())));
    draft.lots.put(s, List.copyOf(out));
    return true;
  }

  /** The hall comes first, and every third lot after it is small. */
  private static int half(int have, int t) {
    if (t < 120 && have == 0) return 8;
    return have % 3 == 2 ? 5 : 6;
  }

  private boolean paved(int x, int z, int reach) {
    if (draft.paved.isEmpty()) return false;
    for (var dx = -reach; dx <= reach; dx++) {
      for (var dz = -reach; dz <= reach; dz++) {
        if (draft.paved.contains(Grid.key(x + dx, z + dz))) return true;
      }
    }
    return false;
  }

  private boolean dry(Site s, int step) {
    var wide = Villages.RESERVE;
    for (var dx = -wide; dx <= wide; dx += step) {
      for (var dz = -wide; dz <= wide; dz += step) {
        if (dx * dx + dz * dz <= wide * wide
            && draft.span(s.host(), s.x() + dx, s.z() + dz) == null) return false;
      }
    }
    return true;
  }

  private @Nullable Lot lot(Site s, List<Lot> others, int half, Random dice) {
    var a = dice.nextDouble() * Math.PI * 2;
    var room = Villages.RESERVE - Villages.SQUARE - 2 * half - 5;
    var q = Villages.SQUARE + half + 4 + dice.nextDouble() * room;
    var x = Noise.fl(s.x() + Math.cos(a) * q);
    var z = Noise.fl(s.z() + Math.sin(a) * q);
    var dx = Math.abs(x - s.x());
    var dz = Math.abs(z - s.z());
    if (Math.hypot(dx + half, dz + half) > Villages.RESERVE) return null;
    for (var o : others) {
      var apart = Math.max(Math.abs(o.at().x() - x), Math.abs(o.at().z() - z));
      if (apart < o.half() + half + 5) return null;
    }
    if (paved(x, z, half + CLEAR)) return null;
    var y = level(s.host(), x, z, half);
    if (y.isEmpty()) return null;
    return new Lot(new Spot(x, y.getAsInt(), z), toward(s, x, z), half);
  }

  /** Doors look toward the square, so paths stay short. */
  private static int toward(Site s, int x, int z) {
    if (Math.abs(s.x() - x) > Math.abs(s.z() - z)) return s.x() > x ? 3 : 1;
    return s.z() > z ? 0 : 2;
  }

  /** The height that moves the least earth, unless the ground is wet or too steep. */
  private OptionalInt level(Island i, int x, int z, int half) {
    var low = Integer.MAX_VALUE;
    var high = Integer.MIN_VALUE;
    var sum = 0;
    var n = 0;
    for (var dx = -half - 1; dx <= half + 1; dx++) {
      for (var dz = -half - 1; dz <= half + 1; dz++) {
        var g = draft.span(i, x + dx, z + dz);
        if (g == null || g.wet()) return OptionalInt.empty();
        low = Math.min(low, g.top());
        high = Math.max(high, g.top());
        sum += g.top();
        n++;
      }
      if (high - low > SLOPE) return OptionalInt.empty();
    }
    return OptionalInt.of(Math.round((float) sum / n) + 1);
  }
}
