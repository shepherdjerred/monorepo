package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Road.Band;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/** Walks the main road from the hub, over every whole bridge, without a single jump. */
final class RoadProof {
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
    // Lamp posts and market stalls stand on a few columns. Free road must all be in reach.
    var missed =
        middle.stream()
            .filter(c -> !columns.contains(Grid.key(c.x(), c.z())))
            .filter(c -> scene.stand(c.x(), c.cell().feet(), c.z()) >= 0)
            .toList();
    out.fact(middle.size() + " columns in the middle of the road");
    out.none("free columns of road that cannot be walked to" + first(missed), missed.size());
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
