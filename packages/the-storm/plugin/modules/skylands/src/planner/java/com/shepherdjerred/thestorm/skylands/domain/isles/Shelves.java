package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.Comparator;
import java.util.List;
import org.jspecify.annotations.Nullable;

/** Hangs a small land high above the edge of a larger one, with a giant beanstalk between them. */
final class Shelves {
  private static final int TRIES = 30;

  private final Draft draft;
  private final Maker maker;
  private final Fits fits;

  Shelves(Draft draft, Maker maker, Fits fits) {
    this.draft = draft;
    this.maker = maker;
    this.fits = fits;
  }

  void place(List<Island> base) {
    var low =
        base.stream()
            .filter(l -> l != base.getFirst() && l.y < 128 && l.r > 100)
            .sorted(Comparator.comparingDouble(l -> l.y - l.r * .2))
            .toList();
    for (var l : low) {
      if (draft.had(Kind.GIANT_BEANSTALK) == Kind.GIANT_BEANSTALK.count().wanted()) return;
      for (var t = 0; t < TRIES; t++) if (shelf(l)) break;
    }
  }

  private boolean shelf(Island l) {
    var a = draft.roll() * Math.PI * 2;
    var r = 62 + draft.roll() * 55;
    var d = l.r * (.55 + draft.roll() * .3);
    var x = l.x + Math.cos(a) * d;
    var z = l.z + Math.sin(a) * d;
    var y = Math.min(236, l.y + 112 + draft.roll() * 50);
    if (y - l.y < 92 || met(l, new Vec(x, y, z), r)) return false;
    var old = l.height;
    l.height = Math.min(l.height, 34);
    var s = maker.land(new Vec(x, y, z), r);
    s.height = 22;
    s.depth = 32;
    s.family = l.family;
    s.biomes = List.of(l.biomes.get(draft.dice().nextInt(l.biomes.size())));
    var site = stalk(l, s);
    if (site == null || fits.crowded(site, 6)) {
      l.height = old;
      draft.lands.removeLast();
      draft.islands.removeLast();
      draft.regrid();
      return false;
    }
    l.plots.add(Draft.plot(site.line().from(), 8, 9, 9));
    draft.sites.add(site);
    draft.link(l, s);
    return true;
  }

  /** Whether another land is already near that height. */
  private boolean met(Island l, Vec at, double r) {
    return draft.lands.stream()
        .anyMatch(o ->
            o != l
                && Math.hypot(o.x - at.x(), o.z - at.z()) < o.r + r + 20
                && Math.abs(o.y - at.y()) < 120);
  }

  /** The stalk climbs past the shelf's rim on the side facing the middle of the land below. */
  private @Nullable Site stalk(Island l, Island s) {
    for (var k = 0; k < 24; k++) {
      var b = Math.atan2(l.z - s.z, l.x - s.x) + (k % 2 == 0 ? 1 : -1) * k * .11;
      var c = Math.cos(b);
      var q = Math.sin(b);
      var e = draft.reach(s, c, q) + 5;
      var foot = new Spot(Noise.fl(s.x + c * e), 0, Noise.fl(s.z + q * e));
      var ground = draft.span(l, foot.x(), foot.z());
      if (ground == null || ground.wet() || ground.r() > .9 || fits.calm(l, foot, 11) > 9) continue;
      var rim = draft.span(s, s.x + c * (e - 9), s.z + q * (e - 9));
      if (rim == null) continue;
      return new Site(
          Kind.GIANT_BEANSTALK,
          new Site.Lands(l, s),
          new Site.Line(
              new Spot(foot.x(), ground.top() + 1, foot.z()),
              new Spot(Noise.fl(s.x + c * (e - 7)), rim.top() + 1, Noise.fl(s.z + q * (e - 7)))),
          new Site.Stand(0, 0, draft.dice().nextLong()));
    }
    return null;
  }
}
