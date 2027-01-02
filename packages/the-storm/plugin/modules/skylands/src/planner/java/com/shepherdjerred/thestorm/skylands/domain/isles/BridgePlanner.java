package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** Finds the best line for a bridge between two lands. */
final class BridgePlanner {
  /** A road has to be able to leave the gate, this far behind it. */
  private static final int BEHIND = 22;

  private final Draft draft;
  private final Fits fits;

  BridgePlanner(Draft draft, Fits fits) {
    this.draft = draft;
    this.fits = fits;
  }

  /**
   * @param in how far behind the coast the gates stand
   */
  private record Line(Site.Line ends, int in, double cost) {
    Spot from() {
      return ends.from();
    }

    Spot to() {
      return ends.to();
    }

    double length() {
      return Math.hypot(to().x() - from().x(), to().z() - from().z());
    }

    double x(double along) {
      return from().x() + (to().x() - from().x()) / length() * along;
    }

    double z(double along) {
      return from().z() + (to().z() - from().z()) / length() * along;
    }
  }

  /** Plans a bridge if there is room for one. */
  boolean link(Island a, Island b, boolean broken) {
    var seed = Noise.mix(draft.seed + a.id * 7919L + b.id * 31L);
    var stand = new Site.Stand(0, broken ? 1 : 0, seed);
    for (var line : lines(a, b)) {
      if (!leaves(a, b, line)) continue;
      var site = new Site(Kind.GREAT_BRIDGE, new Site.Lands(a, b), line.ends(), stand);
      if (fits.crowded(site, 30) || overland(a, b, line) || fits.blocked(site)) continue;
      a.plots.add(Draft.plot(line.from(), 11, 11, 14));
      b.plots.add(Draft.plot(line.to(), 11, 11, 14));
      draft.sites.add(site);
      draft.link(a, b);
      return true;
    }
    return false;
  }

  /** Every line worth a look, the best first. */
  private List<Line> lines(Island a, Island b) {
    var mid = Math.atan2(b.z - a.z, b.x - a.x);
    var lines = new ArrayList<Line>();
    for (var p = -5; p <= 5; p++) {
      for (var q = -5; q <= 5; q++) {
        for (var in = 12; in <= 24; in += 6) {
          var s = gate(a, mid + p * .12, in);
          var t = gate(b, mid + Math.PI + q * .12, in);
          var line = new Site.Line(s, t);
          if (!open(line)) continue;
          var cost = length(line) + 2 * rise(line) + Math.abs(p) * 3 + Math.abs(q) * 3 + in;
          lines.add(new Line(line, in, cost));
        }
      }
    }
    lines.sort(Comparator.comparingDouble(Line::cost));
    return lines;
  }

  private static double length(Site.Line l) {
    return Math.hypot(l.to().x() - l.from().x(), l.to().z() - l.from().z());
  }

  private static int rise(Site.Line l) {
    return Math.abs(l.from().y() - l.to().y());
  }

  /** Both gates can stand, and the road between them is not too steep. */
  private static boolean open(Site.Line l) {
    return l.from().y() != NONE && l.to().y() != NONE && rise(l) <= (length(l) - 30) * .24;
  }

  private static final int NONE = Integer.MIN_VALUE;

  /** Where a gate would stand. Its height is {@link #NONE} where none can. */
  private Spot gate(Island i, double angle, int in) {
    var c = Math.cos(angle);
    var s = Math.sin(angle);
    var d = draft.reach(i, c, s) - in;
    var x = Noise.fl(i.x + c * d);
    var z = Noise.fl(i.z + s * d);
    var g = draft.span(i, x, z);
    return new Spot(x, g == null || g.wet() || g.hold() > 0 ? NONE : g.top() + 1, z);
  }

  private boolean leaves(Island a, Island b, Line l) {
    return fits.calm(a, l.from(), 9) <= 15
        && fits.calm(b, l.to(), 9) <= 15
        && draft.span(a, back(l.from(), l.to(), true)) != null
        && draft.span(b, back(l.to(), l.from(), false)) != null;
  }

  private static Spot back(Spot gate, Spot other, boolean near) {
    var from = near ? gate : other;
    var to = near ? other : gate;
    var len = Math.hypot(to.x() - from.x(), to.z() - from.z());
    var ux = (to.x() - from.x()) / len;
    var uz = (to.z() - from.z()) / len;
    var way = near ? -BEHIND : BEHIND;
    return new Spot(Noise.fl(gate.x() + ux * way), 0, Noise.fl(gate.z() + uz * way));
  }

  /** Whether much of the bridge would hang over one of its own lands. */
  private boolean overland(Island a, Island b, Line l) {
    var over = 0;
    for (var k = l.in() + 14; k < l.length() - l.in() - 14; k += 4) {
      if (draft.span(a, l.x(k), l.z(k)) != null || draft.span(b, l.x(k), l.z(k)) != null) over++;
    }
    return over > 2;
  }
}
