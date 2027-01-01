package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;

import com.shepherdjerred.thestorm.skylands.domain.Lcg48;
import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import java.util.ArrayList;
import java.util.List;
import org.jspecify.annotations.Nullable;

/** Decides where trees and ice spikes stand. The server grows the trees themselves. */
final class Woods {
  /** Tries in one chunk. */
  private static final int TRIES = 15;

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

  /** What would grow on this ground, if anything. */
  private @Nullable TreeSpot tree(Try at, Span s) {
    var i = s.island();
    if (i.shape == Shape.SPIRE || i.shape == Shape.SHARD || s.r() > .92 || s.hold() > .02) {
      return null;
    }
    var biome = ground.biomes.biome(i, at.x(), at.z());
    if (at.roll() > rate(biome, at) / TRIES) return null;
    var type = biome == IsleBiome.ICE_SPIKES ? TreeSpot.ICE : biome.tree(at.dice().kind());
    if (s.wet() && !wades(type, s.water() - s.top())) return null;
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

  private static boolean apart(TreeSpot tree, List<TreeSpot> others) {
    for (var o : others) {
      if (Math.hypot(o.at().x() - tree.at().x(), o.at().z() - tree.at().z()) < tree.room()
          && Math.abs(o.at().y() - tree.at().y()) < 20) return false;
    }
    return true;
  }
}
