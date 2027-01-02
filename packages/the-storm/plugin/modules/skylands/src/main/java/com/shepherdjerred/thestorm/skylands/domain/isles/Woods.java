package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;

import com.shepherdjerred.thestorm.skylands.domain.Lcg48;
import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.jspecify.annotations.Nullable;

/** Decides where trees and ice spikes stand. The server grows the trees themselves. */
final class Woods {
  /** Tries in one chunk. */
  private static final int TRIES = 15;

  /** How far a tree without room may move, and how many other places it may try. */
  private static final int STRAY = 6;

  private static final int SPARES = 12;

  private final Ground ground;
  private final Villages villages;
  private final Road road;
  private final List<Site> buildings;
  private final List<Site> spans;

  Woods(Ground ground, Villages villages, Road road, List<Site> sites) {
    this.ground = ground;
    this.villages = villages;
    this.road = road;
    buildings = sites.stream().filter(s -> !s.spans() && s.kind() != Kind.VILLAGE).toList();
    spans = sites.stream().filter(Site::spans).toList();
  }

  /** One try: a column and the dice rolled for it. */
  private record Try(int x, int z, double roll, TreeDice dice) {}

  private record TreeDice(double kind, long seed) {}

  List<TreeSpot> trees(int cx, int cz) {
    var out = new ArrayList<TreeSpot>();
    var dice = new Lcg48(ground.noise.hash(cx, 0, cz, 400));
    for (var t = 0; t < TRIES; t++) {
      var x = cx * 16 + dice.nextInt(16);
      var z = cz * 16 + dice.nextInt(16);
      var roll = dice.nextDouble();
      var at = new Try(x, z, roll, new TreeDice(dice.nextDouble(), dice.nextLong()));
      var column = ground.column(x, z);
      for (var s : column) {
        var tree = tree(at, s);
        if (tree != null && fits(tree, s, column) && apart(tree, out)) out.add(tree);
      }
    }
    return out;
  }

  /** Places near a tree where the same one could stand. */
  List<TreeSpot> spares(TreeSpot tree) {
    var others = new ArrayList<>(trees(tree.at().x() >> 4, tree.at().z() >> 4));
    others.remove(tree);
    var out = new ArrayList<TreeSpot>();
    for (var dx = -STRAY; dx <= STRAY; dx += 2) {
      for (var dz = -STRAY; dz <= STRAY; dz += 2) {
        if (dx == 0 && dz == 0) continue;
        var spare = spare(tree, tree.at().x() + dx, tree.at().z() + dz);
        if (spare != null && apart(spare, others)) out.add(spare);
      }
    }
    out.sort(Comparator.comparingDouble(s -> away(s, tree)));
    return List.copyOf(out.subList(0, Math.min(SPARES, out.size())));
  }

  private @Nullable TreeSpot spare(TreeSpot tree, int x, int z) {
    var column = ground.column(x, z);
    for (var s : column) {
      var at = new Spot(x, s.top() + 1, z);
      if (Math.abs(at.y() - tree.at().y()) > STRAY || !holds(s, tree.type())) continue;
      if (ground.biomes.biome(s.island(), x, z) != tree.biome()) continue;
      var spare = new TreeSpot(at, tree.type(), tree.biome(), tree.seed());
      if (fits(spare, s, column)) return spare;
    }
    return null;
  }

  /** Whether this is ground for trees, and for this kind. */
  private static boolean holds(Span s, String type) {
    var shape = s.island().shape;
    if (shape == Shape.SPIRE || shape == Shape.SHARD || s.r() > .92 || s.hold() > .02) return false;
    return !s.wet() || wades(type, s.water() - s.top());
  }

  /** What would grow on this ground, if anything. */
  private @Nullable TreeSpot tree(Try at, Span s) {
    var biome = ground.biomes.biome(s.island(), at.x(), at.z());
    if (at.roll() > rate(biome, at) / TRIES) return null;
    var type = biome == IsleBiome.ICE_SPIKES ? TreeSpot.ICE : biome.tree(at.dice().kind());
    if (!holds(s, type)) return null;
    return new TreeSpot(new Spot(at.x(), s.top() + 1, at.z()), type, biome, at.dice().seed());
  }

  private double rate(IsleBiome biome, Try at) {
    if (biome == IsleBiome.ICE_SPIKES) return 1.3;
    var grove = ground.noise.at(at.x() / 48.0, at.z() / 48.0, 401);
    return biome.trees() * (.35 + 1.3 * smooth(grove + .5));
  }

  /** Whether a tree can stand in water this deep. */
  private static boolean wades(String type, int depth) {
    return type.contains("MANGROVE") || (type.equals("SWAMP") && depth < 3);
  }

  private boolean fits(TreeSpot tree, Span s, List<Span> column) {
    var x = tree.at().x();
    var y = tree.at().y();
    var z = tree.at().z();
    return y + tree.height() <= 316
        && !villages.near(x, z, tree.big() ? 48 : 24)
        && !road.near(x, z, 5)
        && !villages.path(x, z)
        && !spanned(x, s.top(), z)
        && !hides(tree)
        && column.stream().noneMatch(o -> roofs(o, tree))
        && even(s, x, z)
        && !(s.island().lava && lake(s.island(), x, z));
  }

  /** Other ground hangs low over it. */
  private static boolean roofs(Span o, TreeSpot tree) {
    return o.bottom() > tree.at().y() && o.bottom() < tree.at().y() + tree.height();
  }

  private boolean even(Span s, int x, int z) {
    for (var k = 0; k < 4; k++) {
      var o = ground.span(s.island(), x + Turn.dx(k) * 2, z + Turn.dz(k) * 2);
      if (o == null || Math.abs(o.top() - s.top()) > 2) return false;
    }
    return true;
  }

  /** Near a basin that holds lava. */
  private boolean lake(Island i, int x, int z) {
    return ground.noise.at(x / 130.0 + i.offset(), z / 130.0, 38) < -.1;
  }

  /** Under, over or beside something that crosses a gap, where a tree would grow into it. */
  private boolean spanned(int x, int y, int z) {
    for (var s : spans) {
      if (y > s.low() - 20 && y < s.high() + 4 && s.away(x, z) < s.kind().radius() + 4) {
        return true;
      }
    }
    return false;
  }

  /** Where it would grow into a building, or a tall one would hide it. */
  private boolean hides(TreeSpot tree) {
    for (var s : buildings) {
      var clear = !tree.big() ? 3 : s.kind().landmark() ? 20 : 9;
      if (Math.abs(tree.at().y() - s.floor()) < 40
          && s.away(tree.at().x(), tree.at().z()) < s.kind().radius() + clear) return true;
    }
    return false;
  }

  /** Distance on the map. */
  private static double away(TreeSpot a, TreeSpot b) {
    return Math.hypot(a.at().x() - b.at().x(), a.at().z() - b.at().z());
  }

  private static boolean apart(TreeSpot tree, List<TreeSpot> others) {
    for (var o : others) {
      if (away(o, tree) < tree.room() && Math.abs(o.at().y() - tree.at().y()) < 20) return false;
    }
    return true;
  }
}
