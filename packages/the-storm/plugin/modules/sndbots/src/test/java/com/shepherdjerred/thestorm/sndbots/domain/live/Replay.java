package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellCode;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footing;
import com.shepherdjerred.thestorm.sndbots.domain.map.MoveRules;
import com.shepherdjerred.thestorm.sndbots.domain.map.Moves;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * Carries out a path on real blocks, one at a time and with sand that falls, and checks that every
 * step can be made when its turn comes. Knows nothing of how the path was found.
 */
final class Replay {
  private static final List<BlockPos> BESIDE =
      List.of(
          new BlockPos(1, 0, 0),
          new BlockPos(-1, 0, 0),
          new BlockPos(0, 0, 1),
          new BlockPos(0, 0, -1),
          new BlockPos(0, 1, 0));

  private final TestBlocks world;
  private final Tools tools;
  private int placed;

  private Replay(TestBlocks world, Tools tools) {
    this.world = world;
    this.tools = tools;
  }

  /**
   * Changes {@code world} and the sand in {@code tools} as a body with its feet in {@code feet}
   * would. Its first step is checked if steps set out from there, as they do not inside a block.
   */
  static void carryOut(TestBlocks world, Tools tools, BlockPos feet, LivePath path) {
    var replay = new Replay(world, tools);
    var at = replay.standing(feet);
    for (var step : path.steps()) {
      for (var labour : step.labour()) replay.work(labour, at);
      if (at != null) replay.step(at, step);
      at = step.cell();
    }
    assertThat(replay.placed).as("blocks placed").isLessThanOrEqualTo(tools.blocks());
  }

  /** The cell a body stands in: the one above its feet if they are on a slab. */
  private @Nullable BlockPos standing(BlockPos feet) {
    var footing = new Footing((x, y, z) -> CellCode.of(world, x, y, z));
    for (var cell : List.of(feet, feet.up()))
      if (footing.node(cell.x(), cell.y(), cell.z())) return cell;
    return null;
  }

  private void work(Labour labour, @Nullable BlockPos body) {
    var cell = labour.cell();
    if (labour.kind() == Labour.Kind.PLACE) {
      assertThat(world.shape(cell)).isIn(BlockShape.PASSABLE, BlockShape.LIQUID);
      world.set(cell, BlockShape.FULL);
      placed++;
      return;
    }
    assertThat(world.shape(cell).blocksMovement()).as("something to break at %s", cell).isTrue();
    assertThat(tools.bedrock).doesNotContain(cell);
    assertThat(tools.kept).doesNotContain(cell);
    for (var beside : BESIDE) {
      var next = cell.offset(beside.x(), beside.y(), beside.z());
      if (world.bounds().contains(next))
        assertThat(world.shape(next))
            .as("beside %s", cell)
            .isNotIn(BlockShape.LIQUID, BlockShape.HAZARD);
    }
    tools.sand.remove(cell);
    world.set(cell, BlockShape.PASSABLE);
    settle(cell, body);
  }

  private void settle(BlockPos hole, @Nullable BlockPos body) {
    for (var cell = hole; tools.sand.remove(cell.up()); cell = cell.up()) {
      if (body != null)
        assertThat(cell.x() == body.x() && cell.z() == body.z() && cell.y() > body.y())
            .as("sand onto the body at %s", body)
            .isFalse();
      world.set(cell.up(), BlockShape.PASSABLE);
      world.set(cell, BlockShape.FULL);
      tools.sand.add(cell);
    }
  }

  private void step(BlockPos from, Step step) {
    var rules = new MoveRules(new Footing((x, y, z) -> CellCode.of(world, x, y, z)));
    rules.at(from.x(), from.y(), from.z());
    var cell = step.cell();
    var made = goes(rules.all(), cell);
    if (!step.labour().isEmpty()) made |= goes(rules.down(), cell) || goes(rules.hoist(), cell);
    assertThat(made).as("from %s to %s after %s", from, cell, step.labour()).isTrue();
  }

  private static boolean goes(Moves moves, BlockPos cell) {
    for (var move = 0; move < moves.count(); move++)
      if (moves.x(move) == cell.x() && moves.y(move) == cell.y() && moves.z(move) == cell.z())
        return true;
    return false;
  }
}
