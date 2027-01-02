package com.shepherdjerred.thestorm.skylands.domain.isles;

/** Finds room for a structure that stands at a coast and reaches out over the void. */
final class CoastPlanner {
  private static final int HIGHEST = 314;
  private static final int LOWEST = -56;

  private final Draft draft;
  private final Fits fits;

  CoastPlanner(Draft draft, Fits fits) {
    this.draft = draft;
    this.fits = fits;
  }

  /** One place on a coast, with room measured along it and away from it. */
  private record Front(Kind kind, Island island, Spot at, Lie lie) {
    /**
     * @param half half the width of its front
     * @param back level ground behind the front
     */
    private record Lie(int turn, int half, int back) {}

    int half() {
      return lie.half();
    }

    int x(int ahead, int side) {
      return at.x() + Turn.dx(lie.turn()) * ahead + Turn.dz(lie.turn()) * side;
    }

    int z(int ahead, int side) {
      return at.z() + Turn.dz(lie.turn()) * ahead - Turn.dx(lie.turn()) * side;
    }
  }

  /** Tries one random place on the coast that faces a quarter turn. */
  boolean place(Kind k, Island i, int turn) {
    var a = Math.atan2(Turn.dz(turn), Turn.dx(turn)) + (draft.roll() - .5) * .7;
    var e = draft.reach(i, Math.cos(a), Math.sin(a)) - 3;
    var x = Noise.fl(i.x + Math.cos(a) * e);
    var z = Noise.fl(i.z + Math.sin(a) * e);
    var in = Math.min(12, k.radius() + 2);
    var s = draft.span(i, x - Turn.dx(turn) * in, z - Turn.dz(turn) * in);
    if (s == null || s.hold() > 0 || s.wet() || fits.tooNear(k, x, z)) return false;
    var at = new Spot(x, s.top() + 1, z);
    var lie =
        new Front.Lie(
            turn, k.radius() + (k.find() ? 0 : 1), k.find() ? k.radius() + 4 : k.radius() + 12);
    var front = new Front(k, i, at, lie);
    if (!straight(front, s.top())) return false;
    if (at.y() + k.up() > HIGHEST || at.y() - k.down() < LOWEST) return false;
    var stand = new Site.Stand(turn, at.y(), draft.dice().nextLong());
    var site = new Site(k, new Site.Lands(i, null), new Site.Line(at, at), stand);
    if (fits.crowded(site, k.find() ? 58 : 60) || !open(front) || !alone(front)) return false;
    i.quays.add(
        new Quay(
            at,
            turn,
            k.find() ? lie.half() : lie.half() - 3,
            new Quay.Depth(lie.back(), k.find() ? 12 : 30)));
    draft.sites.add(site);
    return true;
  }

  /** The ground behind must really be there, and the coast must not wrap round in front. */
  private boolean straight(Front f, int top) {
    var i = f.island();
    for (var side = -f.half(); side <= f.half(); side += Math.max(3, f.half() / 3)) {
      var back = -f.lie().back();
      var g = draft.span(i, f.x(back, side), f.z(back, side));
      if (g == null || g.wet() || Math.abs(g.top() - top) > (f.kind().find() ? 5 : 9)) return false;
      for (var d = 28; d < f.kind().out() + 14; d += 8) {
        if (draft.span(i, f.x(d, side), f.z(d, side)) != null) return false;
      }
    }
    return true;
  }

  /** No other island in the space over the void. */
  private boolean open(Front f) {
    var y = f.at().y();
    for (var d = 2; d < f.kind().out() + 6; d += 4) {
      for (var side = -f.half() - 6; side <= f.half() + 6; side += Math.max(3, f.half() / 2)) {
        if (meets(f, d, side, new Reach(y - f.kind().down(), y + f.kind().up()))) return false;
      }
    }
    return true;
  }

  /** No other island in the ground behind it. */
  private boolean alone(Front f) {
    var y = f.at().y();
    for (var d = 0; d <= f.lie().back(); d += 3) {
      for (var side = -f.half() - 8; side <= f.half() + 8; side += 3) {
        if (meets(f, -d, side, new Reach(y - 34, y + 6))) return false;
      }
    }
    return true;
  }

  private record Reach(int low, int high) {}

  private boolean meets(Front f, int ahead, int side, Reach reach) {
    for (var c : draft.ground.column(f.x(ahead, side), f.z(ahead, side))) {
      if (c.island() != f.island() && c.bottom() < reach.high() && c.top() > reach.low()) {
        return true;
      }
    }
    return false;
  }
}
