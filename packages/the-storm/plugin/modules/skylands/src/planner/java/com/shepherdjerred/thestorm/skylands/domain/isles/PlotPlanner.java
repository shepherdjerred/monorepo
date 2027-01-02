package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Kind.Mount;
import java.util.OptionalInt;

/** Finds room for a structure that stands on, in or under the ground. */
final class PlotPlanner {
  private static final int HIGHEST = 314;
  private static final int LOWEST = -56;

  private final Draft draft;
  private final Fits fits;
  private final VillagePlanner villages;

  PlotPlanner(Draft draft, Fits fits, VillagePlanner villages) {
    this.draft = draft;
    this.fits = fits;
    this.villages = villages;
  }

  /** Stands on a small island of its own, in the middle of it. */
  static boolean lonely(Kind kind) {
    return kind == Kind.STORM_SPIRE || kind == Kind.FROZEN_TITAN;
  }

  /**
   * Tries one random place.
   *
   * @param gap distance to keep from other structures
   */
  boolean place(Kind k, Island i, double gap) {
    var q = away(k, i);
    var a = draft.roll() * Math.PI * 2;
    var x = Noise.fl(i.x + Math.cos(a) * q);
    var z = Noise.fl(i.z + Math.sin(a) * q);
    var s = draft.span(i, x, z);
    if (s == null || !suits(k, s, x, z)) return false;
    var at = new Spot(x, floor(k, s), z);
    var under = k.mount() == Mount.UNDER ? roof(at.y(), s) : at.y();
    if (!inside(k, at.y(), under)) return false;
    var line = new Site.Line(at, new Spot(x, under, z));
    var lands = new Site.Lands(i, null);
    // The cheap question comes before the ones that measure ground.
    if (fits.crowded(new Site(k, lands, line, new Site.Stand(0, under, 0)), gap)) return false;
    if (meets(k, i, at) || (k != Kind.VILLAGE && !whole(k, i, at))) return false;
    var turn = facing(k, i, at);
    if (turn < 0) return false;
    var seed = draft.dice().nextLong();
    var site = new Site(k, lands, line, new Site.Stand(turn, under, seed));
    if (k == Kind.VILLAGE && !villages.settle(site)) return false;
    if (k != Kind.VILLAGE && k != Kind.STILT_HUT) i.plots.add(plot(site));
    draft.sites.add(site);
    return true;
  }

  /** How far from the middle of the island to try. */
  private double away(Kind k, Island i) {
    if (!i.land() || lonely(k)) return draft.roll() * Math.max(0, i.r * .55 - k.radius());
    return Math.sqrt(draft.roll()) * Math.max(0, i.r - k.radius());
  }

  /** How much ground a building needs below it. */
  private static int deep(Kind k) {
    return k.mount() == Mount.INSIDE ? k.down() + 6 : 8;
  }

  /** Whether all of it is within the heights that are used. */
  private static boolean inside(Kind k, int y, int under) {
    if (y + k.up() > HIGHEST || y - deep(k) < LOWEST) return false;
    return k.mount() != Mount.UNDER || under - k.down() >= LOWEST - 2;
  }

  private static Plot plot(Site s) {
    var k = s.kind();
    var fixed = k.mount() == Mount.UNDER ? OptionalInt.of(s.floor()) : OptionalInt.empty();
    var edge = new Plot.Edge(k.radius(), k.find() ? 6 : 12);
    return new Plot(s.line().from(), 0, edge, new Plot.Rock(deep(k), fixed));
  }

  private boolean suits(Kind k, Span s, int x, int z) {
    if (s.hold() > 0 || (s.wet() && k != Kind.STILT_HUT) || fits.tooNear(k, x, z)) return false;
    var i = s.island();
    var boggy = draft.ground.biomes.biome(i, x, z).boggy();
    if (k == Kind.STILT_HUT ? !boggy : boggy && k.radius() > 12) return false;
    var at = new Spot(x, 0, z);
    if (k == Kind.VILLAGE) {
      return fits.calm(i, at, 40) <= 16 && fits.calm(i, at, Villages.SQUARE + 2) <= 6;
    }
    if (fits.calm(i, at, k.radius() + 2) > rough(k)) return false;
    return k != Kind.CLOCKWORK_OBSERVATORY || s.top() >= i.y + 9;
  }

  private static int rough(Kind k) {
    if (k.landmark()) return 16;
    return k.find() ? 6 : 10;
  }

  private static int floor(Kind k, Span s) {
    if (lonely(k)) return (int) s.island().y + 8;
    if (k == Kind.STILT_HUT) return (int) Math.round(s.island().y + 1) + 1;
    return s.top() + 1;
  }

  /** Where a hanging building hangs from: the underside of the land, in whole flights of stairs. */
  private static int roof(int y, Span s) {
    return (int) (y - 8 * Math.max(3, Math.round((y - s.bottom()) / 8.0)));
  }

  /** Ground filled in for the plot must not meet a neighbour. */
  private boolean meets(Kind k, Island i, Spot at) {
    var reach = k.radius() + 14;
    for (var dx = -reach; dx <= reach; dx += 3) {
      for (var dz = -reach; dz <= reach; dz += 3) {
        var x = at.x() + dx;
        var z = at.z() + dz;
        if (draft.span(i, x, z) != null) continue;
        for (var c : draft.ground.column(x, z)) {
          if (c.bottom() < at.y() + 8 && c.top() > at.y() - 40) return true;
        }
      }
    }
    return false;
  }

  /** Ground under the whole footprint, whichever way it turns. */
  private boolean whole(Kind k, Island i, Spot at) {
    var r = k.radius();
    for (var dx = -r; dx <= r; dx++) {
      for (var dz = -r; dz <= r; dz++) {
        if (dx * dx + dz * dz <= r * r && draft.span(i, at.x() + dx, at.z() + dz) == null) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * The quarter turn with the easiest way in, or -1. A bank in front is worst, then a cliff at the
   * doorstep; a view further out costs nothing.
   */
  private int facing(Kind k, Island i, Spot at) {
    var best = 0;
    var least = 1e9;
    var from = draft.dice().nextInt(4);
    for (var q = 0; q < 4; q++) {
      var turn = (from + q) % 4;
      var cost = approach(k, i, at, turn);
      if (cost < least) {
        least = cost;
        best = turn;
      }
    }
    return least > (k.find() ? 110 : 900) ? -1 : best;
  }

  private double approach(Kind k, Island i, Spot at, int turn) {
    var cost = 0.0;
    for (var side = -2; side <= 2; side += 2) {
      for (var near = 1; near <= 12; near++) {
        var d = k.radius() + near;
        var x = at.x() + Turn.dx(turn) * d + Turn.dz(turn) * side;
        var z = at.z() + Turn.dz(turn) * d - Turn.dx(turn) * side;
        var g = draft.span(i, x, z);
        cost += g == null ? (near < 5 ? 4 : 0) : step(g, g.top() + 1 - at.y(), near);
        if (g != null && k.find() && side == 0 && g.top() + 1 - at.y() > 2) cost += 999;
      }
    }
    return cost;
  }

  private static double step(Span g, int rise, int near) {
    var pond = g.wet() && near < 5 ? 3 : 0;
    if (rise > 0) return rise * rise + pond;
    return pond + (near < 7 ? -rise * .5 : 0);
  }
}
