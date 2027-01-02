package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.live.Labour;
import com.shepherdjerred.thestorm.sndbots.domain.live.Toil;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Reflex;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexInput;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexState;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.SummonView;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.stream.Stream;

/**
 * One tick of a bot that may have to dig or build on its way. It walks up to where the next block
 * is worked on from, and there it puts everything else down and works, unless an enemy is upon it.
 * Pure.
 */
public final class Shift {

  /** This near where it is to stand, in blocks, a body goes the rest of the way by itself. */
  private static final double NEAR = 0.8;

  /** How far above or below where it is to stand a body's feet may be: a slab or a stair. */
  private static final double LEVEL = 0.6;

  /** How high a body that puts a block where it stood has to jump, and the most it ever does. */
  private static final double CLEAR = 1;

  private static final double APEX = 1.3;

  /**
   * A bot and what it sees.
   *
   * @param life which of its lives this is: what was decided in another is not for this body
   */
  public record Body(CombatantView self, Percept percept, int life) {}

  private static final List<BodyCommand> WAIT = List.of(new BodyCommand.Stop());

  private final Decision decision;
  private final List<BodyCommand> commands;

  private Shift(Decision decision, List<BodyCommand> commands) {
    this.decision = decision;
    this.commands = List.copyOf(commands);
  }

  /**
   * What {@code body}, with {@code toil} on its way, is to do on this tick of its {@code decision}.
   */
  public static Shift of(Optional<Toil> toil, Decision decision, Body body, BlockView ground) {
    var task =
        toil.filter(now -> now.life() == decision.lifeEpoch() && now.life() == body.life())
            .map(now -> now.next(ground));
    if (task.isEmpty()) return new Shift(decision, List.of());
    var now = task.orElseThrow();
    var ahead = decision.going(now.before());
    if (now.labour().isEmpty() || beset(body)) return new Shift(ahead, List.of());
    return at(now, ahead, body.self());
  }

  /** Whether an enemy or a beast of theirs is upon it, so that it has to put its work down. */
  static boolean beset(Body body) {
    var feet = body.self().pos();
    var seen = body.percept();
    return Stream.concat(
            seen.visible().stream().map(CombatantView::pos),
            seen.summons().stream().map(SummonView::pos))
        .anyMatch(enemy -> enemy.distance(feet) <= ReflexInput.CONTACT);
  }

  private static Shift at(Toil.Task task, Decision ahead, CombatantView self) {
    var labour = task.labour().orElseThrow();
    var stand = task.stand();
    var cell = BlockPos.of(stand.plus(0, LEVEL, 0));
    var hoists = labour.kind() == Labour.Kind.PLACE && labour.cell().equals(cell);
    var rise = self.pos().y() - stand.y();
    var column = BlockPos.of(self.pos().withY(stand.y() + LEVEL)).equals(cell);
    if (column && rise >= -LEVEL && rise <= (hoists ? APEX : LEVEL))
      return new Shift(
          ahead.undistracted(), task.cleared() ? work(labour, self, hoists && rise < CLEAR) : WAIT);
    var close = self.pos().horizontalDistance(stand) <= NEAR && Math.abs(rise) <= LEVEL;
    return task.before().isEmpty() || close
        ? new Shift(ahead.undistracted(), List.of(new BodyCommand.MoveToward(stand, false)))
        : new Shift(ahead, List.of());
  }

  private static List<BodyCommand> work(Labour labour, CombatantView self, boolean low) {
    var commands = new ArrayList<BodyCommand>();
    var look = Facing.looking(self.eye(), labour.cell().center());
    commands.add(new BodyCommand.Look(look.yaw(), look.pitch()));
    commands.add(new BodyCommand.Stop());
    if (low) commands.add(new BodyCommand.Jump(false));
    else
      commands.add(
          labour.kind() == Labour.Kind.BREAK
              ? new BodyCommand.Break(labour.cell())
              : new BodyCommand.Place(labour.cell()));
    return commands;
  }

  /** What its reflexes are to follow. */
  public Decision decision() {
    return decision;
  }

  /**
   * What it does instead of {@code step}, which its reflexes chose, having been as {@code before}.
   * A drawn bow is lowered and not loosed, for the arrow would hit the block it is turned to.
   */
  public Reflex.Step over(ReflexState before, Reflex.Step step) {
    if (commands.isEmpty()) return step;
    var all = new ArrayList<BodyCommand>();
    if (before.isDrawing()) all.add(new BodyCommand.CancelUse());
    for (var command : step.commands())
      if (lowers(command) || (putsAway(command) && !before.isDrawing())) all.add(command);
    all.addAll(commands);
    return new Reflex.Step(step.state().withActiveJump(Optional.empty()).withDrawStart(-1), all);
  }

  private static boolean putsAway(BodyCommand command) {
    return command instanceof BodyCommand.CancelUse || command instanceof BodyCommand.ReleaseUse;
  }

  private static boolean lowers(BodyCommand command) {
    return command instanceof BodyCommand.Sneak(var sneaking) && !sneaking;
  }
}
