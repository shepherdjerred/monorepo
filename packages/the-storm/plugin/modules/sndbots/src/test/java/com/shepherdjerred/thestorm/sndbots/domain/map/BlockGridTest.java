package com.shepherdjerred.thestorm.sndbots.domain.map;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Arrays;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class BlockGridTest {

  private static final BlockPos CELL = new BlockPos(3, -2, 5);

  private final BlockGrid grid =
      new BlockGrid(new GridBounds(new BlockPos(-4, -4, -4), 12, 12, 12));

  @Test
  void rememberEverythingAboutABlock() {
    var stair =
        new Block(
            BlockShape.STAIRS, true, false, StairQuarters.NORTH_WEST | StairQuarters.NORTH_EAST);
    assertThat(grid.at(CELL)).isEqualTo(Block.AIR);
    assertThat(grid.set(CELL, stair)).isTrue();
    assertThat(grid.at(CELL)).isEqualTo(stair);
    assertThat(grid.halfStepQuarters(3, -2, 5)).isEqualTo(stair.halfSteps());
  }

  @Test
  void countOnlyRealChanges() {
    assertThat(grid.set(CELL, Block.AIR)).isFalse();
    assertThat(grid.revision()).isZero();
    grid.set(CELL, Block.SOLID);
    assertThat(grid.revision()).isEqualTo(1);
  }

  @Test
  void copiesAndGridsTakenEarlierDoNotChange() {
    var copy = new BlockGrid(grid.publish());
    var photograph = VoxelGrid.from(grid);
    grid.set(CELL, Block.SOLID);
    assertThat(copy.shape(CELL)).isEqualTo(BlockShape.PASSABLE);
    assertThat(photograph.blocksMovement(CELL)).isFalse();
  }

  @Test
  void raysMeetTheSameBlocksAsInABakedGrid() {
    var random = new SplittableRandom(4);
    for (var n = 0; n < 200; n++) {
      grid.set(grid.bounds().cell(random.nextInt(grid.bounds().volume())), Block.SOLID);
    }
    var baked = VoxelGrid.from(grid);
    for (var n = 0; n < 500; n++) {
      var from = point(random);
      var to = point(random);
      for (var layer : VoxelGrid.Layer.values()) {
        assertThat(grid.raycast(from, to, layer)).isEqualTo(baked.raycast(from, to, layer));
        var out = BlockPos.of(to).offset(9, 0, 0);
        assertThat(grid.blocks(out, layer)).isEqualTo(baked.blocks(out, layer));
      }
    }
  }

  @Test
  void aViewNeverChangesAndShowsOnlyWhatWasPublished() {
    var before = grid.now();
    grid.set(CELL, Block.SOLID);
    assertThat(grid.now()).isSameAs(before);
    var after = grid.publish();
    grid.set(CELL, Block.WATER);
    assertThat(grid.now()).isSameAs(after);
    assertThat(before.at(CELL)).isEqualTo(Block.AIR);
    assertThat(after.at(CELL)).isEqualTo(Block.SOLID);
    assertThat(grid.at(CELL)).isEqualTo(Block.WATER);
    assertThat(grid.publish()).isSameAs(grid.publish());
  }

  @Test
  void aChangeCopiesOnlyTheCubeItIsIn() {
    var before = grid.publish();
    grid.set(CELL, Block.SOLID);
    grid.set(CELL.up(), Block.SOLID);
    var after = grid.publish();
    Set<byte[]> shared = Collections.newSetFromMap(new IdentityHashMap<>());
    Collections.addAll(shared, before.cubes);
    assertThat(after.cubes.length).isEqualTo(8);
    assertThat(Arrays.stream(after.cubes).filter(cube -> !shared.contains(cube)).count())
        .isEqualTo(1);
  }

  @Test
  void aViewSaysWhereItChangedSinceAnEarlierOne() {
    grid.set(CELL, Block.SOLID);
    var first = grid.publish();
    var far = new BlockPos(-3, 3, -3);
    grid.set(far, Block.SOLID);
    var second = grid.publish();
    assertThat(second.changedSince(first.revision())).containsExactly(Cube.of(far));
    assertThat(second.changedSince(0)).containsExactlyInAnyOrder(Cube.of(far), Cube.of(CELL));
    assertThat(second.changedSince(second.revision())).isEmpty();
    assertThat(second.changedSince(first.revision(), far, far.up())).isTrue();
    assertThat(second.changedSince(first.revision(), CELL, CELL.up())).isFalse();
    assertThat(
            second.changedSince(
                first.revision(), CELL.offset(-90, -90, -90), CELL.offset(90, 90, 90)))
        .isTrue();
  }

  @Test
  void blocksReadFromASourceAreAllThere() {
    for (var n = 0; n < 12; n++) grid.set(new BlockPos(n - 4, 0, 2), Block.WATER);
    var read = BlockGrid.of(grid.bounds(), (x, y, z) -> grid.at(new BlockPos(x, y, z)));
    for (var n = 0; n < grid.bounds().volume(); n++) {
      var cell = grid.bounds().cell(n);
      assertThat(read.at(cell)).isEqualTo(grid.at(cell));
    }
    assertThat(read.revision()).isZero();
  }

  @Test
  void everyBlockSurvivesItsCode() {
    for (var shape : BlockShape.values()) {
      for (var marks = 0; marks < 8; marks++) {
        var traits = new Block.Traits((marks & 1) != 0, (marks & 2) != 0, (marks & 4) != 0);
        var block = new Block(shape, traits, 0);
        assertThat(Block.of(block.code())).isEqualTo(block);
      }
    }
    for (var half = 1; half <= StairQuarters.ALL; half++) {
      var stair = new Block(BlockShape.STAIRS, true, false, half);
      assertThat(Block.of(stair.code())).isEqualTo(stair);
      assertThat(Block.of(stair.soaked().code())).isEqualTo(stair.soaked());
    }
  }

  /** Two far corners always change together, so a reader that ever sees them differ saw half. */
  @Test
  void readersOnOtherThreadsNeverSeeHalfAChange() throws Exception {
    var low = new BlockPos(-4, -4, -4);
    var high = new BlockPos(7, 7, 7);
    var done = new AtomicBoolean();
    try (var readers = Executors.newFixedThreadPool(3)) {
      var reading =
          IntStream.range(0, 3)
              .mapToObj(ignored -> readers.submit(() -> wrong(low, high, done)))
              .toList();
      for (var n = 0; n < 200_000; n++) {
        var next = n % 2 == 0 ? Block.SOLID : Block.AIR;
        grid.set(low, next);
        grid.set(high, next);
        grid.publish();
      }
      done.set(true);
      for (var reader : reading) assertThat(reader.get()).isEmpty();
    }
  }

  /** Reads until {@code done}; says what was wrong with a view, if anything ever was. */
  private String wrong(BlockPos low, BlockPos high, AtomicBoolean done) {
    var latest = 0L;
    while (!done.get()) {
      var view = grid.now();
      if (!view.at(low).equals(view.at(high))) return "half a change";
      if (view.revision() < latest) return "an older view after a newer one";
      latest = view.revision();
    }
    return "";
  }

  private static Vec3 point(SplittableRandom random) {
    return new Vec3(
        random.nextDouble(-3.9, 7.9), random.nextDouble(-3.9, 7.9), random.nextDouble(-3.9, 7.9));
  }
}
