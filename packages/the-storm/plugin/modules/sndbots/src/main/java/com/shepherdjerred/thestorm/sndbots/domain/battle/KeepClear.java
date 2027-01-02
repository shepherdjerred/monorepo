package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.app.battle.Danger;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ActiveJump;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Reflex;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.IntStream;

/**
 * Runs a bot out of reach of what is about to blow up. It overrules where the bot was walking and
 * nothing else, so a bot goes on looking and fighting as it runs. Pure.
 */
public final class KeepClear {

  /** How far past a danger's reach a bot runs. */
  static final double MARGIN = 1;

  private static final int HEADINGS = 16;
  private static final double STRIDE = 3;

  /** Above a step a bot can walk up, below its head. */
  private static final double CHEST = 1.1;

  /** How far down ground may be for a bot to run there. */
  private static final int DROP = 3;

  private KeepClear() {}

  /** What of {@code dangers} {@code bot} should fear: all but what it carries itself. */
  public static List<Danger> feared(List<Danger> dangers, UUID bot) {
    return dangers.stream()
        .filter(danger -> danger.carrier().filter(bot::equals).isEmpty())
        .toList();
  }

  /**
   * What a bot at {@code feet} about to take {@code step} does instead, when it is in reach of one
   * of {@code dangers}: it runs. A bot in the air lands first.
   */
  public static Reflex.Step heed(Reflex.Step step, Vec3 feet, List<Danger> dangers, CellGrid grid) {
    var flying =
        step.state()
            .activeJump()
            .filter(jump -> jump.stage() == ActiveJump.Stage.AIRBORNE)
            .isPresent();
    if (dangers.isEmpty() || flying) return step;
    return way(feet, dangers, grid)
        // A run-up not taken would hold every other step to its runway.
        .map(to ->
            new Reflex.Step(
                step.state().withActiveJump(Optional.empty()), instead(step.commands(), to)))
        .orElse(step);
  }

  /**
   * Where a bot standing at {@code feet} runs to: of the ways it could take, the one that leaves it
   * furthest from {@code dangers}. Empty when none of them reaches it.
   */
  public static Optional<Vec3> way(Vec3 feet, List<Danger> dangers, CellGrid grid) {
    if (room(feet, dangers) >= MARGIN) return Optional.empty();
    return IntStream.range(0, HEADINGS)
        .mapToObj(heading -> stride(feet, 2 * Math.PI * heading / HEADINGS))
        .max(
            Comparator.<Vec3, Boolean>comparing(to -> open(grid, feet, to))
                .thenComparingDouble(to -> room(to, dangers)));
  }

  private static Vec3 stride(Vec3 feet, double angle) {
    return feet.plus(StrictMath.cos(angle) * STRIDE, 0, StrictMath.sin(angle) * STRIDE);
  }

  /** How far {@code at} is from the nearest danger's reach; negative within it. */
  private static double room(Vec3 at, List<Danger> dangers) {
    return dangers.stream()
        .mapToDouble(danger ->
            at.distance(new Vec3(danger.at().x(), danger.at().y(), danger.at().z()))
                - danger.radius())
        .min()
        .orElse(Double.POSITIVE_INFINITY);
  }

  /** Whether nothing is in the way to {@code to} and there is ground there. */
  private static boolean open(CellGrid grid, Vec3 from, Vec3 to) {
    var chest = to.plus(0, CHEST, 0);
    return grid.raycast(from.plus(0, CHEST, 0), chest, VoxelGrid.Layer.MOVEMENT).isEmpty()
        && grid.raycast(chest, to.plus(0, -DROP, 0), VoxelGrid.Layer.MOVEMENT).isPresent();
  }

  /** {@code commands} with the bot running to {@code to} instead of wherever they took it. */
  public static List<BodyCommand> instead(List<BodyCommand> commands, Vec3 to) {
    var kept = new ArrayList<BodyCommand>();
    for (var command : commands) {
      if (!moves(command)) kept.add(command);
    }
    kept.add(new BodyCommand.Sneak(false));
    kept.add(new BodyCommand.MoveToward(to, true));
    return List.copyOf(kept);
  }

  private static boolean moves(BodyCommand command) {
    return command instanceof BodyCommand.MoveToward
        || command instanceof BodyCommand.Stop
        || command instanceof BodyCommand.Jump
        || command instanceof BodyCommand.Sneak;
  }
}
