package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;

import com.shepherdjerred.thestorm.skylands.domain.isles.Draft.Origin;
import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import java.util.ArrayList;
import java.util.List;

/** Loose rocks around the small islands, and stone arches between them. */
final class Trimmings {
  private final Draft draft;
  private final Maker maker;

  /** Arches still without feet: those wait until the structures are in. */
  private final List<Wish> wishes = new ArrayList<>();

  Trimmings(Draft draft, Maker maker) {
    this.draft = draft;
    this.maker = maker;
  }

  private record Wish(Island from, Island to, double thick, double rise) {}

  void decorate() {
    for (var i : List.copyOf(draft.islands)) {
      var origin = draft.origins.get(i);
      if (i.shape == Shape.SPIRE || i.land() || origin == null) continue;
      for (var k = 0; k < origin.mood().shards; k++) shard(i, origin.mood());
      wish(i, origin);
    }
  }

  private void shard(Island of, Mood mood) {
    var a = draft.roll() * Math.PI * 2;
    var r = 4.5 + draft.roll() * 8;
    var d = of.r + r + 2 + draft.roll() * 9;
    var y = of.y + (draft.roll() * 2 - 1.1) * 22;
    var form = new Maker.Form(Shape.SHARD, r, mood, of);
    var i = maker.make(new Vec(of.x + Math.cos(a) * d, y, of.z + Math.sin(a) * d), form);
    if (Math.hypot(i.x, i.z) + r > Draft.LIMIT) return;
    if (!maker.clear(i, of, new Maker.Room(2, 0))) return;
    i.family = of.family;
    i.biomes = of.biomes;
    maker.add(i, form);
  }

  private void wish(Island i, Origin origin) {
    var from = origin.parent();
    if (from == null || draft.roll() >= origin.mood().arches || origin.stacked()) return;
    if (from.land() || from.shape == Shape.SPIRE || Math.abs(from.y - i.y) >= 24) return;
    var thick = Math.min(3.2 + draft.roll() * 2.2, Math.min(from.r, i.r) * .24);
    wishes.add(new Wish(from, i, thick, 12 + draft.roll() * 14));
  }

  /**
   * Stands both feet of every arch on real ground, just inside the coast. One that cannot stand, or
   * would cut a structure, goes.
   */
  void arches() {
    for (var w : wishes) {
      var a = w.from();
      var b = w.to();
      var len = Math.hypot(b.x - a.x, b.z - a.z);
      var dx = (b.x - a.x) / len;
      var dz = (b.z - a.z) / len;
      var s0 = foot(a, dx, dz);
      var s1 = len - foot(b, -dx, -dz);
      if (s1 - s0 < 12) continue;
      var g = draft.span(a, a.x + dx * s0, a.z + dz * s0);
      var h = draft.span(b, b.x - dx * (len - s1), b.z - dz * (len - s1));
      if (g == null || h == null || g.wet() || h.wet()) continue;
      if (Math.abs(g.top() - h.top()) > 30) continue;
      var near = new Arch.Foot(a, s0, g.top());
      var arch = new Arch(near, new Arch.Foot(b, s1, h.top()), w.thick(), w.rise());
      if (draft.sites.stream().anyMatch(s -> cuts(arch, s))) continue;
      draft.arches.add(arch);
      draft.ground.add(arch);
    }
  }

  private double foot(Island i, double dx, double dz) {
    var d = i.r;
    while (d > 2 && draft.radial(i, i.x + dx * d, i.z + dz * d) >= 1) d -= .5;
    return Math.max(1, d - Math.min(4, d * .3));
  }

  private static boolean cuts(Arch arch, Site s) {
    var a = arch.near().island();
    var b = arch.far().island();
    if (Math.abs(s.x() - a.x) > 400 || Math.abs(s.z() - a.z) > 400) return false;
    var len = Math.hypot(b.x - a.x, b.z - a.z);
    var dx = (b.x - a.x) / len;
    var dz = (b.z - a.z) / len;
    for (var t = 0; t <= 12; t++) {
      var q = lerp(arch.near().along() - 6, arch.far().along() + 6, t / 12.0);
      var y = lerp(arch.near().ground(), arch.far().ground(), t / 12.0);
      if (s.away(a.x + dx * q, a.z + dz * q) < s.kind().radius() + 8
          && s.low() < y + arch.rise() + 4
          && s.high() > y - 12) return true;
    }
    return false;
  }
}
