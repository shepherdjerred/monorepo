package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Draft.Origin;
import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import java.util.List;
import org.jspecify.annotations.Nullable;

/** Makes islands and tells whether there is room for them. */
final class Maker {
  private final Draft draft;

  Maker(Draft draft) {
    this.draft = draft;
  }

  /**
   * @param parent the island it grows from
   */
  record Form(Shape shape, double r, Mood mood, @Nullable Island parent) {}

  /** Rolls an island. It is not part of the world until it is added. */
  Island make(Vec at, Form form) {
    var dice = draft.dice();
    var shape = form.shape();
    var r = form.r();
    var i = new Island(shape, dice.nextLong());
    i.x = at.x();
    i.y = at.y();
    i.z = at.z();
    i.r = r;
    i.elong = shape == Shape.SPIRE ? 1 : 1 + dice.nextDouble() * .45;
    var a = dice.nextDouble() * Math.PI;
    i.cos = Math.cos(a);
    i.sin = Math.sin(a);
    i.height = height(form);
    i.depth = depth(form);
    if (shape == Shape.RIDGE) {
      i.elong = 2 + dice.nextDouble() * .8;
      i.depth *= .8;
    }
    i.depth = Math.min(i.depth, at.y() + 50);
    return i;
  }

  private double height(Form form) {
    var r = form.r();
    return switch (form.shape()) {
      case MESA -> 7 + r * .06;
      case PEAK -> Math.min(form.mood() == Mood.STACK ? 40 : 95, 24 + r * .85);
      case CRATER -> 9 + r * .16;
      case SPIRE -> 34 + draft.roll() * 42;
      case SHARD -> 2 + draft.roll() * 4;
      case LAND -> 70;
      case RIDGE -> 7 + r * .2;
      case SLAB -> 3 + r * .24;
      case CRESCENT -> 6 + r * .09;
      case SPLIT -> 10 + r * .1;
    };
  }

  private double depth(Form form) {
    var r = form.r();
    return switch (form.shape()) {
      case SPIRE -> 45 + draft.roll() * 35;
      case SHARD -> r * (1.4 + draft.roll());
      default ->
          (form.mood() == Mood.STACK ? 9 + r * .4 : 16 + r * form.mood().depth)
              * (.8 + draft.roll() * .4);
    };
  }

  /** Makes one of the large islands and adds it. */
  Island land(Vec at, double r) {
    var form = new Form(Shape.LAND, r, Mood.ISLES, null);
    var i = make(at, form);
    i.elong = 1 + draft.roll() * .3;
    i.height = Math.min(78, 6 + r * .3);
    i.depth = Math.min(72, 20 + r * .22);
    draft.lands.add(i);
    add(i, form);
    return i;
  }

  /** Flat ground comes in five outlines. Broken ones need some size to read. */
  Shape mesa(double r) {
    var v = draft.roll();
    if (v < .4 || r < 15) return Shape.MESA;
    if (v < .55) return Shape.RIDGE;
    if (v < .7 || r < 22) return Shape.SLAB;
    return v < .85 ? Shape.CRESCENT : Shape.SPLIT;
  }

  void add(Island i, Form form) {
    add(i, new Origin(form.mood(), form.parent(), false));
  }

  void add(Island i, Origin origin) {
    i.id = draft.islands.size();
    draft.islands.add(i);
    draft.origins.put(i, origin);
    draft.ground.add(i);
    if (i.biomes.isEmpty() && !i.land()) climate(i);
  }

  /** The biome of the nearest coast, or now and then another from the same family. */
  private void climate(Island i) {
    var best = draft.lands.getFirst();
    var near = 1e9;
    for (var l : draft.lands) {
      var q = Math.hypot(i.x - l.x, i.z - l.z) - l.r;
      if (q < near) {
        near = q;
        best = l;
      }
    }
    var d = Math.max(.01, Math.hypot(i.x - best.x, i.z - best.z));
    var e = Math.min(d, best.r * .7);
    var x = Noise.fl(best.x + (i.x - best.x) / d * e);
    var z = Noise.fl(best.z + (i.z - best.z) / d * e);
    i.family = best.family;
    var biome = biome(draft.ground.biomes.biome(best, x, z), IsleBiome.of(best.family));
    i.biomes = List.of(biome);
    i.lava =
        i.family == Family.STORM
            && i.shape == Shape.CRATER
            && biome.trees() < 1
            && draft.dice().nextInt(3) > 0;
  }

  private IsleBiome biome(IsleBiome coast, List<IsleBiome> all) {
    var dice = draft.dice();
    if (coast != IsleBiome.MUSHROOM_FIELDS && !coast.boggy() && dice.nextInt(5) != 0) return coast;
    IsleBiome out;
    do out = all.get(dice.nextInt(all.size()));
    while (out.boggy());
    return out;
  }

  // ---- room ----------------------------------------------------------------------------------

  /**
   * @param near least distance to the island it grows from
   * @param wide least distance to any other; 0 when only the first counts
   */
  record Room(double near, double wide) {}

  /** Whether an island fits where it is without touching anything. */
  boolean clear(Island i, @Nullable Island parent, Room room) {
    if (onSite(i)) return false;
    var far = i.r + Math.max(room.near(), room.wide());
    for (var gx = Grid.square(i.x - far); gx <= Grid.square(i.x + far); gx++) {
      for (var gz = Grid.square(i.z - far); gz <= Grid.square(i.z + far); gz++) {
        for (var o : draft.ground.islands.in(gx, gz)) if (meets(i, o, parent, room)) return false;
      }
    }
    return true;
  }

  private boolean meets(Island i, Island o, @Nullable Island parent, Room room) {
    return o.land() ? sinks(i, o, room.near()) : touches(i, o, o.equals(parent), room);
  }

  private boolean touches(Island i, Island o, boolean parent, Room room) {
    var close = parent || room.wide() == 0;
    var head = close ? 19 : 36;
    if (Draft.bottom(i) > Draft.top(o) + head || Draft.bottom(o) > Draft.top(i) + head) {
      return false;
    }
    var dx = o.x - i.x;
    var dz = o.z - i.z;
    var d = Math.max(.01, Math.hypot(dx, dz));
    if (d >= o.r + i.r + Math.max(room.near(), room.wide())) return false;
    var coasts = draft.reach(i, dx / d, dz / d) + draft.reach(o, -dx / d, -dz / d);
    return d < coasts + (close ? room.near() : room.wide())
        || pokes(i, o, room.near())
        || pokes(o, i, room.near());
  }

  /**
   * True when some point just outside one outline is inside the other. The line between centres
   * misses this for long or hooked shapes.
   */
  private boolean pokes(Island i, Island o, double gap) {
    for (var k = 0; k < 24; k++) {
      var c = Math.cos(k * Math.PI / 12);
      var s = Math.sin(k * Math.PI / 12);
      var e = draft.reach(i, c, s);
      if (draft.radial(o, i.x + c * (e + gap), i.z + s * (e + gap)) < 1
          || draft.radial(o, i.x + c * e, i.z + s * e) < 1) return true;
    }
    return false;
  }

  /** Whether an island would run into a land. */
  private boolean sinks(Island i, Island land, double gap) {
    for (var k = 0; k <= 16; k++) {
      var q = k == 16 ? 0 : i.r + gap;
      var a = k * Math.PI / 8;
      var c = draft.span(land, i.x + Math.cos(a) * q, i.z + Math.sin(a) * q);
      if (c != null && Draft.bottom(i) < c.top() + 17 && Draft.top(i) > c.bottom() - 17) {
        return true;
      }
    }
    return false;
  }

  private boolean onSite(Island i) {
    for (var s : draft.sites) {
      if (s.low() > Draft.top(i) + 9 || Draft.bottom(i) > s.high() + 9) continue;
      if (s.away(i.x, i.z) < i.r + s.kind().radius() + 7 && s.host() != i) return true;
    }
    return false;
  }
}
