package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Tests the blocks of a structure that is shaped to its gap. */
final class SpanBlocks {
  /**
   * Dark places on five bridges of the isles-v1 world, where monsters may appear. They were there
   * when it opened; lighting them means a new plan. No other place may be dark.
   */
  private static final Set<Spot> KNOWN_DARK =
      Set.of(
          new Spot(83, 141, -989),
          new Spot(1883, 106, -1257),
          new Spot(-90, 140, 569),
          new Spot(-91, 140, 570),
          new Spot(310, 75, 874),
          new Spot(310, 75, 875),
          new Spot(311, 75, 875),
          new Spot(311, 75, 876),
          new Spot(312, 75, 877),
          new Spot(468, 46, 1272));

  private final Site s;
  private final Scene scene;
  private final Map<Long, String> own;

  private SpanBlocks(Subject subject) {
    s = subject.site();
    scene = subject.scene();
    own = subject.own();
  }

  /**
   * @param own its own blocks, without the air it cuts
   */
  record Subject(Site site, Scene scene, Map<Long, String> own) {}

  static Map<Long, String> own(Structure structure) {
    var out = new HashMap<Long, String>();
    var shaped = structure.shaped();
    if (shaped == null) return out;
    for (var chunk : shaped.parts().keySet()) {
      var c = new BlockChunk(Grid.keyX(chunk), Grid.keyZ(chunk));
      shaped.draw(c);
      c.each((x, y, z, b) -> out.put(Cells.key(x, y, z), b.state()));
    }
    return out;
  }

  static void check(String name, Subject subject, Report out) {
    var blocks = new SpanBlocks(subject);
    blocks.report(name + ": floating blocks", blocks.floating(), out);
    blocks.report(name + ": blocks without a hold", blocks.unheld(), out);
    blocks.report(name + ": leaves that decay", blocks.rotting(), out);
    var dark = blocks.dark();
    var known = dark.stream().filter(k -> KNOWN_DARK.contains(Cells.spot(k))).count();
    if (known > 0) out.fact(name + ": " + known + " known dark floors");
    blocks.report(
        name + ": dark floors",
        dark.stream().filter(k -> !KNOWN_DARK.contains(Cells.spot(k))).toList(),
        out);
    blocks.report(name + ": blocks in other land", blocks.strays(), out);
  }

  private void report(String what, List<Long> bad, Report out) {
    if (bad.isEmpty()) return;
    out.problem(what + ", " + bad.size() + " such as " + Cells.spot(bad.getFirst()));
  }

  // ---- hold ---------------------------------------------------------------------------------

  /** Blocks in no group that touches land, or for a bridge a floating rock of its own. */
  private List<Long> floating() {
    var bad = new ArrayList<Long>();
    var seen = new HashSet<Long>();
    for (var e : own.entrySet()) {
      if (Shapes.light(e.getValue()) || !seen.add(e.getKey())) continue;
      var group = new ArrayList<>(List.of(e.getKey()));
      var held = false;
      for (var k = 0; k < group.size(); k++) held |= spread(group.get(k), group, seen);
      if (!held) bad.addAll(group);
    }
    return bad;
  }

  /** Adds the blocks beside one to its group. True when it is held from outside. */
  private boolean spread(long from, List<Long> group, Set<Long> seen) {
    var block = own.getOrDefault(from, "");
    var held = s.kind() == Kind.GREAT_BRIDGE && block.startsWith("deepslate");
    for (var d : Shapes.NEAR) {
      var at = Cells.beside(from, d);
      var mine = own.get(at);
      if (mine == null) held |= Shapes.tall(scene.get(Cells.spot(at))) == 1;
      else if (!Shapes.light(mine) && seen.add(at)) group.add(at);
    }
    return held;
  }

  /** Hanging and standing things without the block they need. */
  private List<Long> unheld() {
    var bad = new ArrayList<Long>();
    own.forEach((k, b) -> {
      if (b.equals(scene.get(Cells.spot(k))) && !holds(b, Cells.spot(k))) bad.add(k);
    });
    return bad;
  }

  private boolean full(int x, int y, int z) {
    return Shapes.full(scene.get(x, y, z));
  }

  private boolean holds(String b, Spot at) {
    var name = Shapes.name(b);
    var up = scene.get(at.x(), at.y() + 1, at.z());
    var above = up == null ? "" : up;
    var hangs = Shapes.full(up);
    if (b.contains("hanging=true") || name.equals("iron_chain")) {
      return hangs || above.contains("chain");
    }
    if (name.startsWith("cave_vines")) return hangs || above.startsWith("cave_vines_plant");
    if (name.equals("hanging_roots")) return hangs;
    if (name.endsWith("carpet") || name.endsWith("lantern")) {
      return full(at.x(), at.y() - 1, at.z());
    }
    if (name.equals("vine")) return clings(b, above, at);
    var loose = name.equals("sand") || name.equals("red_sand") || name.equals("gravel");
    return !loose || scene.get(at.x(), at.y() - 1, at.z()) != null;
  }

  private boolean clings(String vine, String above, Spot at) {
    for (var k = 0; k < 4; k++) {
      var side = Turn.COMPASS.get(k) + "=true";
      var hangs = above.startsWith("vine") && above.contains(side);
      if (vine.contains(side) && !hangs && !full(at.x() + Turn.dx(k), at.y(), at.z() + Turn.dz(k)))
        return false;
    }
    return true;
  }

  private List<Long> rotting() {
    return own.entrySet().stream()
        .filter(e -> e.getValue().contains("leaves"))
        .filter(e -> !e.getValue().contains("persistent=true"))
        .map(Map.Entry::getKey)
        .toList();
  }

  // ---- light --------------------------------------------------------------------------------

  /** Places to stand on the structure that no light reaches. */
  private List<Long> dark() {
    var level = light();
    var bad = new ArrayList<Long>();
    for (var k : own.keySet()) {
      var x = Cells.x(k);
      var y = Cells.y(k) + 1;
      var z = Cells.z(k);
      var at = Cells.key(x, y, z);
      var floor = scene.get(x, y - 1, z);
      var here = scene.get(x, y, z);
      if (floor == null || !Shapes.full(floor) || floor.contains("leaves")) continue;
      if (here != null && !Shapes.light(here)) continue;
      if (scene.tall(x, y + 1, z) == 0 && level.getOrDefault(at, 0) == 0) bad.add(at);
    }
    return bad;
  }

  private Map<Long, Integer> light() {
    var level = new HashMap<Long, Integer>();
    var todo = new ArrayDeque<Long>();
    var chunks = new HashSet<Long>();
    for (var k : own.keySet()) chunks.add(Grid.key(Cells.x(k) >> 4, Cells.z(k) >> 4));
    for (var chunk : chunks) {
      scene
          .chunk(Grid.keyX(chunk), Grid.keyZ(chunk))
          .each((x, y, z, b) -> {
            var glow = Shapes.glow(b.state());
            if (glow == 0) return;
            level.put(Cells.key(x, y, z), glow);
            todo.add(Cells.key(x, y, z));
          });
    }
    spread(level, todo);
    return level;
  }

  private void spread(Map<Long, Integer> level, Deque<Long> todo) {
    while (!todo.isEmpty()) {
      long k = todo.remove();
      var next = level.getOrDefault(k, 0) - 1;
      for (var d : Shapes.NEAR) {
        var at = Cells.beside(k, d);
        if (next < 1 || level.getOrDefault(at, 0) >= next) continue;
        if (Shapes.full(scene.get(Cells.spot(at)))) continue;
        level.put(at, next);
        todo.add(at);
      }
    }
  }

  // ---- neighbours ---------------------------------------------------------------------------

  /** Blocks inside an island, arch or site that has nothing to do with this one. */
  private List<Long> strays() {
    var columns = new HashMap<Long, List<Long>>();
    for (var k : own.keySet()) {
      columns.computeIfAbsent(Grid.key(Cells.x(k), Cells.z(k)), c -> new ArrayList<>()).add(k);
    }
    var sites =
        scene.isles.plan().built().structures().stream()
            .map(Structure::site)
            .filter(o -> !o.equals(s))
            .toList();
    var bad = new ArrayList<Long>();
    columns.forEach((column, cells) -> {
      var x = Grid.keyX(column);
      var z = Grid.keyZ(column);
      for (var g : scene.isles.ground().column(x, z)) {
        if (g.island().equals(s.host()) || g.island().equals(s.other())) continue;
        within(cells, g.bottom(), g.top()).forEach(bad::add);
      }
      for (var o : sites) {
        if (o.away(x, z) >= o.kind().radius()) continue;
        within(cells, o.low(), o.high()).stream().limit(1).forEach(bad::add);
      }
    });
    return bad;
  }

  private static List<Long> within(List<Long> cells, double low, double high) {
    return cells.stream().filter(k -> Cells.y(k) >= low && Cells.y(k) <= high).toList();
  }
}
