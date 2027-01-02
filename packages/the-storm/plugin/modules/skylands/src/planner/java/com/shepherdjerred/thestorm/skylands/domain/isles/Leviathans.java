package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Lays skeletons across the open sky between two lands of about the same height. */
final class Leviathans {
  private static final Kind KIND = Kind.SKY_LEVIATHAN;
  private static final double NEAR = 62;
  private static final double FAR = 190;
  private static final double DROP = 50;

  /** From the coast to the middle of the skull or the tail. */
  private static final int INLAND = 20;

  private final Draft draft;
  private final Fits fits;

  Leviathans(Draft draft, Fits fits) {
    this.draft = draft;
    this.fits = fits;
  }

  private record Pair(Island a, Island b) {}

  void place(List<Island> base) {
    draft.dice(KIND);
    var pairs = pairs(base);
    Collections.shuffle(pairs, draft.dice());
    for (var p : pairs) {
      if (draft.had(KIND) == KIND.count().wanted()) return;
      place(p.a(), p.b());
    }
  }

  private List<Pair> pairs(List<Island> base) {
    var out = new ArrayList<Pair>();
    for (var a : base) {
      for (var b : base) {
        if (a.id >= b.id || !suits(a) || !suits(b) || Math.abs(a.y - b.y) >= DROP) continue;
        var gap = draft.coast(a, b);
        if (gap > NEAR && gap < FAR) out.add(new Pair(a, b));
      }
    }
    return out;
  }

  private static boolean suits(Island i) {
    return Draft.ring(i) >= KIND.count().ring() && i.r > 75;
  }

  private void place(Island a, Island b) {
    for (var s : draft.sites) {
      if (s.kind() == KIND && Math.hypot(s.x() - a.x, s.z() - a.z) < 260) return;
    }
    var d = Math.hypot(b.x - a.x, b.z - a.z);
    var dx = (b.x - a.x) / d;
    var dz = (b.z - a.z) / d;
    var u = draft.reach(a, dx, dz) - INLAND;
    var v = draft.reach(b, -dx, -dz) - INLAND;
    var x = Noise.fl(a.x + dx * u);
    var z = Noise.fl(a.z + dz * u);
    var ex = Noise.fl(b.x - dx * v);
    var ez = Noise.fl(b.z - dz * v);
    var s = draft.span(a, x, z);
    var e = draft.span(b, ex, ez);
    if (s == null || e == null || !bare(s) || !bare(e)) return;
    var line = new Site.Line(new Spot(x, s.top() + 1, z), new Spot(ex, e.top() + 1, ez));
    if (fits.calm(a, line.from(), 9) > 9 || fits.calm(b, line.to(), 9) > 9) return;
    var stand = new Site.Stand(0, 0, draft.dice().nextLong());
    var site = new Site(KIND, new Site.Lands(a, b), line, stand);
    if (fits.crowded(site, 40) || fits.blocked(site) || fits.tooNear(KIND, x, z)) return;
    a.plots.add(Draft.plot(line.from(), 15, 11, 14));
    b.plots.add(Draft.plot(line.to(), 15, 11, 14));
    draft.sites.add(site);
    draft.link(a, b);
  }

  private static boolean bare(Span s) {
    return !s.wet() && s.hold() <= 0;
  }
}
