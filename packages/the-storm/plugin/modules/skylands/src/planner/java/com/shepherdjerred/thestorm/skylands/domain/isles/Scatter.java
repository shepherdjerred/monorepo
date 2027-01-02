package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;

import com.shepherdjerred.thestorm.skylands.domain.isles.Draft.Origin;
import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import java.util.ArrayDeque;
import java.util.Deque;

/**
 * Rings of islands grow outward from the lands until there are enough. Fewer and larger ones read
 * better than a cloud of crumbs.
 */
final class Scatter {
  private static final int ENOUGH = 2900;
  private static final int LOWEST = -60;
  private static final int HIGHEST = 303;

  private final Draft draft;
  private final Maker maker;
  private final Deque<Island> active = new ArrayDeque<>();

  Scatter(Draft draft, Maker maker) {
    this.draft = draft;
    this.maker = maker;
  }

  void place() {
    active.addAll(draft.islands);
    while (!active.isEmpty() && draft.islands.size() < ENOUGH) {
      var from = active.remove();
      var tries = from.land() ? (int) (from.r * .2) : 4;
      for (var t = 0; t < tries; t++) grow(from);
    }
  }

  private void grow(Island from) {
    var x = from.x;
    var z = from.z;
    if (from.land()) {
      var a = draft.roll() * 6.283;
      x += Math.cos(a) * from.r;
      z += Math.sin(a) * from.r;
    }
    var mood = Mood.at(draft.noise, x, z);
    var gap = 14 + draft.roll() * 24;
    var r = lerp(12, mood == Mood.ISLES ? 72 : 54, Math.pow(draft.roll(), 1.6));
    var shape = shape(mood, r);
    if (shape == Shape.SPIRE) r = 10 + draft.roll() * 8;
    var a = draft.roll() * Math.PI * 2;
    var stacked = draft.roll() < (from.land() ? .3 : mood.stack * .8);
    var y = Math.clamp(from.y + (draft.roll() * 2 - 1) * 34, -5, 250);
    var i = maker.make(new Vec(x, y, z), new Maker.Form(shape, r, mood, from));
    var way = new Way(Math.cos(a), Math.sin(a), gap);
    if (!(stacked ? stack(i, from, way) : beside(i, from, way))) return;
    if (Math.hypot(i.x, i.z) + r > Draft.LIMIT) return;
    var adrift = shore(i) - r > 42;
    if (adrift && (from.land() || draft.dice().nextInt(5) > 1)) return;
    if (!maker.clear(i, from, new Maker.Room(12, adrift ? 52 : 32))) return;
    maker.add(i, new Origin(mood, from, stacked));
    active.add(i);
  }

  private Shape shape(Mood mood, double r) {
    var v = draft.roll();
    if (v < mood.mesa) return maker.mesa(r);
    if (v < mood.peak) return Shape.PEAK;
    return v < mood.crater ? Shape.CRATER : Shape.SPIRE;
  }

  /**
   * @param c east-west part of the direction
   * @param s north-south part
   */
  private record Way(double c, double s, double gap) {}

  private boolean beside(Island i, Island from, Way way) {
    var c = way.c();
    var s = way.s();
    var q = draft.reach(from, c, s) + draft.reach(i, -c, -s) + way.gap();
    i.x = from.x + c * q;
    i.z = from.z + s * q;
    return true;
  }

  /** Above or below the island it grows from. False when that is too high or too low. */
  private boolean stack(Island i, Island from, Way way) {
    var share = draft.roll();
    var q =
        from.land()
            ? Math.sqrt(share) * from.r * .9
            : lerp(.45, .95, share) * Math.max(from.r, i.r);
    i.x = from.x + way.c() * q;
    i.z = from.z + way.s() * q;
    var high = Draft.top(from);
    var low = Draft.bottom(from);
    if (from.land()) {
      var ground = draft.span(from, i.x, i.z);
      high = ground == null ? from.y : ground.top();
      low = ground == null ? from.y - 30 : ground.bottom();
    }
    var gap = Math.max(20, way.gap());
    i.y = draft.dice().nextBoolean() ? high + gap + i.depth + 4 : low - gap - i.height - 3;
    return Draft.bottom(i) >= LOWEST && Draft.top(i) <= HIGHEST;
  }

  /** Distance from an island's centre to the nearest coast of a land. */
  private double shore(Island i) {
    var shore = 1e9;
    for (var l : draft.lands) {
      var dx = i.x - l.x;
      var dz = i.z - l.z;
      var q = Math.max(.01, Math.hypot(dx, dz));
      if (q - l.r < shore) shore = Math.min(shore, q - draft.reach(l, dx / q, dz / q));
    }
    return shore;
  }
}
