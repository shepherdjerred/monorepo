package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;

import com.shepherdjerred.thestorm.skylands.domain.isles.Road.Band;
import com.shepherdjerred.thestorm.skylands.domain.isles.Road.Cell;
import com.shepherdjerred.thestorm.skylands.domain.isles.Road.Lamp;
import com.shepherdjerred.thestorm.skylands.domain.isles.Road.Slab;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Plans the Great Skyway on land. On each island it starts at one end and adds the others one at a
 * time, each by the easiest way to the road already there.
 */
final class RoadPlanner {
  /** Half the width of the road. */
  private static final double WIDE = 3.4;

  /** Points between two lamps, and from a lamp to the side of the road. */
  private static final int LAMPS = 44;

  private static final double ASIDE = 4.6;

  private final Draft draft;
  private final Map<Long, Strip> strips = new HashMap<>();
  private final RoadSurface surface = new RoadSurface();
  private final List<Lamp> lamps = new ArrayList<>();

  private RoadPlanner(Draft draft) {
    this.draft = draft;
  }

  /**
   * One column of road.
   *
   * @param edge 0 in the middle, 1 at the kerb
   */
  private record Strip(double edge, Island land) {}

  static Road plan(Draft draft) {
    var planner = new RoadPlanner(draft);
    RoadEnd.all(draft.sites).forEach(planner::join);
    planner.surface.even();
    return new Road(planner.slabs(), planner.lamps);
  }

  private void join(Island island, List<RoadEnd> ends) {
    var ground = new Columns(draft.ground, island);
    var finder = new RoadFinder(draft, ground, ends);
    var root = ends.getFirst().at();
    var there = new HashMap<Long, Vec>();
    there.put(RoadFinder.node(root.x(), root.z()), new Vec(root.x() + .5, root.y(), root.z() + .5));
    for (var e : ends) surface.fix(e.at());
    for (var e : ends.subList(1, ends.size())) {
      var nodes = finder.search(e.at(), there.keySet());
      var joint = nodes == null ? null : there.get(nodes.getLast());
      if (nodes == null || joint == null) {
        throw new IllegalStateException("No road to " + e.site().kind() + " at " + e.at());
      }
      var line = new RoadLine(ground, e.at(), nodes, joint);
      for (var p : line.points) there.putIfAbsent(RoadFinder.node(p.x(), p.z()), p);
      lay(ground, line);
      light(island, line);
    }
  }

  /** A point of the line and how far off it is. */
  private record Near(double away, double height) {
    private Near or(Near other) {
      return other.away < away ? other : this;
    }
  }

  private void lay(Columns ground, RoadLine line) {
    var near = new HashMap<Long, Near>();
    for (var p : line.points) {
      for (var x = fl(p.x() - WIDE - 1); x <= p.x() + WIDE + 1; x++) {
        for (var z = fl(p.z() - WIDE - 1); z <= p.z() + WIDE + 1; z++) {
          var d = Math.hypot(x + .5 - p.x(), z + .5 - p.z());
          if (d > WIDE) continue;
          near.merge(Grid.key(x, z), new Near(d, p.y()), Near::or);
        }
      }
    }
    near.forEach((k, v) -> lay(ground, k, v));
  }

  private void lay(Columns ground, long k, Near v) {
    var s = ground.at(Grid.keyX(k), Grid.keyZ(k));
    var old = strips.get(k);
    if (s == null || (old != null && old.edge() <= v.away() / WIDE)) return;
    surface.set(k, v.height());
    if (s.wet()) surface.drown(k, s.water() + 2.0);
    strips.put(k, new Strip(v.away() / WIDE, ground.island));
  }

  /** Lamps on both sides in turn. */
  private void light(Island island, RoadLine line) {
    var points = line.points;
    for (var q = 30; q < points.size() - 30; q += LAMPS) {
      var a = points.get(q - 2);
      var b = points.get(q + 2);
      var p = points.get(q);
      var d = Math.hypot(b.x() - a.x(), b.z() - a.z());
      if (d < .1) continue;
      var side = q / LAMPS % 2 == 0 ? 1 : -1;
      var x = fl(p.x() - (b.z() - a.z()) / d * side * ASIDE);
      var z = fl(p.z() + (b.x() - a.x()) / d * side * ASIDE);
      lamps.add(new Lamp(new Spot(x, fl(p.y()), z), island));
    }
  }

  // ---- what the plugin reads -----------------------------------------------------------------

  private Map<Long, Slab> slabs() {
    var chunks = new HashMap<Long, @Nullable Cell[]>();
    strips.forEach((k, strip) -> {
      var x = Grid.keyX(k);
      var z = Grid.keyZ(k);
      var cells =
          chunks.computeIfAbsent(
              Grid.key(x >> 4, z >> 4), c -> new @Nullable Cell[BlockChunk.LAYER]);
      var half = (int) Math.round(surface.height(k) * 2);
      cells[(z & 15) * 16 + (x & 15)] = new Cell(half, Band.of(strip.edge()), strip.land());
    });
    var out = new HashMap<Long, Slab>();
    chunks.forEach((k, cells) -> out.put(k, slab(k, cells)));
    return out;
  }

  /** From the lowest block that the road may set to the highest that it may clear. */
  private Slab slab(long chunk, @Nullable Cell[] cells) {
    var low = BlockChunk.HIGH;
    var high = BlockChunk.LOW;
    for (var k = 0; k < cells.length; k++) {
      var cell = cells[k];
      if (cell == null) continue;
      var x = Grid.keyX(chunk) * 16 + k % 16;
      var z = Grid.keyZ(chunk) * 16 + k / 16;
      var s = draft.ground.span(cell.land(), x, z);
      if (s == null) continue;
      low = Math.min(low, Math.min(s.top(), cell.feet() - 2));
      high = Math.max(high, cell.feet() + 4);
    }
    return new Slab(cells, low, high);
  }
}
