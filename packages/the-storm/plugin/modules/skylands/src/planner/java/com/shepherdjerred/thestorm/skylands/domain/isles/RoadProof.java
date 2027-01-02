package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Road.Band;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/** Walks the main road from the hub, over every whole bridge, without a single jump. */
final class RoadProof {
  /** How far anybody should have to step aside for something on the road. */
  private static final int DETOUR = 4;

  private final Isles isles;
  private final Scene scene;
  private final Road road;
  private final List<Site> bridges;
  private final Report out = new Report();

  private RoadProof(Isles isles) {
    this.isles = isles;
    scene = new Scene(isles);
    road = isles.plan().road();
    bridges =
        isles.plan().built().structures().stream()
            .map(Structure::site)
            .filter(s -> s.kind() == Kind.GREAT_BRIDGE && s.floor() == 0)
            .toList();
  }

  static Report run(Isles isles) {
    var proof = new RoadProof(isles);
    proof.walk();
    return proof.out;
  }

  private boolean near(int x, int z) {
    return road.near(x, z, 1) || bridges.stream().anyMatch(s -> s.away(x, z) < 15);
  }

  /** A column of road. */
  private record Cell(int x, int z, Road.Cell cell) {}

  /** The columns in the middle of the road, from west to east. */
  private List<Cell> middle() {
    var out = new ArrayList<Cell>();
    road.slabs().keySet().stream()
        .sorted()
        .forEach(chunk -> {
          for (var k = 0; k < BlockChunk.LAYER; k++) {
            var x = Grid.keyX(chunk) * 16 + k / 16;
            var z = Grid.keyZ(chunk) * 16 + k % 16;
            var cell = road.at(x, z);
            if (cell != null && !cell.band().past(Band.INNER)) out.add(new Cell(x, z, cell));
          }
        });
    return out;
  }

  private void walk() {
    var middle = middle();
    var hub = isles.plan().lands().islands().getFirst();
    var from =
        middle.stream()
            .filter(c -> c.cell().band() == Band.MIDDLE && c.cell().land().equals(hub))
            .findFirst()
            .orElseThrow(() -> new IllegalStateException("The hub has no road"));
    var seen =
        new Walker(scene, this::near).walk(Cells.key(from.x(), from.cell().feet(), from.z()));
    var columns = new HashSet<Long>();
    for (var k : seen) columns.add(Grid.key(Cells.x(k), Cells.z(k)));

    out.fact("walked " + seen.size() + " cells of road and bridge from the hub");
    for (var s : bridges) {
      for (var gate : List.of(Frame.gate(s, false), Frame.gate(s, true))) {
        out.require(reached(gate, columns), "The road does not reach the gate at " + gate.at());
      }
    }
    // Lamp posts and market stalls stand on a few columns. All the rest must be in reach.
    var missed =
        middle.stream()
            .filter(c -> !columns.contains(Grid.key(c.x(), c.z())))
            .filter(c -> scene.stands(c.x(), c.cell().feet(), c.z()))
            .toList();
    out.fact(middle.size() + " columns in the middle of the road");
    out.none("free columns of road that cannot be walked to" + first(missed), missed.size());
    pass(middle.stream().filter(c -> !columns.contains(Grid.key(c.x(), c.z()))).toList(), seen);
  }

  /**
   * Walks around everything that stands on the road: whoever is on one side of it must get to every
   * other side without leaving the road or going far.
   */
  private void pass(List<Cell> taken, Set<Long> seen) {
    var left = new ArrayList<>(taken);
    var count = 0;
    while (!left.isEmpty()) {
      var thing = thing(left);
      count++;
      var beside = seen.stream().filter(k -> beside(thing, k, 1)).sorted().toList();
      var at = thing.getFirst().x() + " " + thing.getFirst().z();
      if (beside.isEmpty()) {
        out.problem("Nobody gets near what stands on the road at " + at);
        continue;
      }
      var around =
          new Walker(
                  scene, (x, z) -> road.near(x, z, 1) && beside(thing, Cells.key(x, 0, z), DETOUR))
              .walk(beside.getFirst());
      out.require(around.containsAll(beside), "Nobody gets past what stands on the road at " + at);
    }
    out.fact("looked for a way past " + count + " things on " + taken.size() + " columns of road");
  }

  /** Takes the columns of one thing off a list. */
  private static List<Cell> thing(List<Cell> left) {
    var thing = new ArrayList<>(List.of(left.removeFirst()));
    for (var k = 0; k < thing.size(); k++) {
      var at = Cells.key(thing.get(k).x(), 0, thing.get(k).z());
      var more = left.stream().filter(c -> beside(List.of(c), at, 2)).toList();
      thing.addAll(more);
      left.removeAll(more);
    }
    return thing;
  }

  private static boolean beside(List<Cell> thing, long key, int reach) {
    return thing.stream()
        .anyMatch(
            c -> Math.max(Math.abs(c.x() - Cells.x(key)), Math.abs(c.z() - Cells.z(key))) <= reach);
  }

  private static String first(List<Cell> missed) {
    @Nullable Cell cell = missed.isEmpty() ? null : missed.getFirst();
    return cell == null ? "" : ", such as " + cell.x() + " " + cell.cell().feet() + " " + cell.z();
  }

  /** Whether somebody got past a gatehouse. */
  private static boolean reached(Frame gate, Set<Long> columns) {
    for (var d = 9; d < 13; d++) {
      var at = gate.ahead(-d);
      if (columns.contains(Grid.key(at.x(), at.z()))) return true;
    }
    return false;
  }
}
