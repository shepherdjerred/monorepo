package com.shepherdjerred.thestorm.sndbots.domain.map;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import java.util.ArrayList;
import java.util.BitSet;
import java.util.List;
import java.util.Random;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** The fast sight table against {@link VoxelGrid#canSee}, asked ray by ray. */
final class RegionSightTest {

  @ParameterizedTest
  @ValueSource(ints = {1, 2, 3})
  void everyPairInATownAgreesWithTheGrid(int seed) {
    var town = new SyntheticTown(6, 6, 48, seed);
    var graph = NavGraphBuilder.build(town, town.bases());
    var eyes = new ArrayList<List<Vec3>>();
    for (var node = seed; node < graph.nodeCount(); node += 23)
      eyes.add(List.of(graph.feet(node).plus(0, CombatantView.EYE_HEIGHT, 0)));
    agrees(VoxelGrid.from(town).potentialSight(), eyes);
  }

  /** Scattered blocks leave many rays that only just pass or touch an edge. */
  @ParameterizedTest
  @ValueSource(ints = {4, 12, 40})
  void everyPairAmongScatteredBlocksAgreesWithTheGrid(int spacing) {
    var bounds = new GridBounds(new BlockPos(-9, -5, 30), 24, 12, 20);
    var random = new Random(spacing);
    var sight = new BitSet();
    for (var cell = 0; cell < bounds.volume(); cell++)
      if (random.nextInt(spacing) == 0) sight.set(cell);
    var eyes = new ArrayList<List<Vec3>>();
    for (var region = 0; region < 250; region++) {
      var samples = new ArrayList<Vec3>();
      for (var eye = 0; eye <= region % 3; eye++) {
        var feet = bounds.cell(random.nextInt(bounds.volume())).feet();
        samples.add(feet.plus(0, random.nextBoolean() ? 0.62 : 0.12, 0));
      }
      eyes.add(samples);
    }
    agrees(new VoxelGrid(bounds, new BitSet(), sight, new BitSet()), eyes);
  }

  @Test
  void joinedRegionsSeeEachOtherThroughAnything() {
    var bounds = new GridBounds(new BlockPos(0, 0, 0), 9, 2, 1);
    var wall = new BitSet();
    wall.set(bounds.index(4, 0, 0));
    var eyes = List.of(List.of(new Vec3(1.5, 0.62, 0.5)), List.of(new Vec3(7.5, 0.62, 0.5)));
    var grid = new VoxelGrid(bounds, new BitSet(), wall, new BitSet());
    assertThat(new RegionSight(grid, eyes, new BitSet()).canSee(1, 0)).isFalse();
    var joined = new BitSet();
    joined.set(1, 3);
    assertThat(new RegionSight(grid, eyes, joined).canSee(1, 0)).isTrue();
  }

  private static void agrees(VoxelGrid grid, List<List<Vec3>> eyes) {
    var count = eyes.size();
    var expected = new BitSet(count * count);
    for (var a = 0; a < count; a++) {
      expected.set(a * count + a);
      for (var b = a + 1; b < count; b++) {
        if (anyClear(grid, eyes.get(a), eyes.get(b))) {
          expected.set(a * count + b);
          expected.set(b * count + a);
        }
      }
    }
    assertThat(expected.cardinality()).isBetween(count + 1, count * count - 1);
    var sight = new RegionSight(grid, eyes, new BitSet());
    assertThat(sight.table()).isEqualTo(expected);
    assertThat(asked(sight, count)).as("asked pair by pair").isEqualTo(expected);
    assertThat(asked(sight, count)).as("asked again").isEqualTo(expected);
  }

  private static BitSet asked(RegionSight sight, int count) {
    var answers = new BitSet(count * count);
    IntStream.range(0, count * count)
        .filter(pair -> sight.canSee(pair / count, pair % count))
        .forEach(answers::set);
    return answers;
  }

  private static boolean anyClear(VoxelGrid grid, List<Vec3> from, List<Vec3> to) {
    return from.stream().anyMatch(eye -> to.stream().anyMatch(other -> grid.canSee(eye, other)));
  }
}
