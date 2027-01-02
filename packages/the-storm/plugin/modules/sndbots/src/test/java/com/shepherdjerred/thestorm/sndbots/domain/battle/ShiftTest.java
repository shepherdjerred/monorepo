package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Labour;
import com.shepherdjerred.thestorm.sndbots.domain.live.Step;
import com.shepherdjerred.thestorm.sndbots.domain.live.Toil;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Reflex;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexState;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.SummonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** What a body does on each tick of digging and building. */
final class ShiftTest {
  private static final BlockPos STAND = new BlockPos(5, 3, 5);
  private static final BlockPos NEXT = new BlockPos(6, 3, 5);
  private static final Labour FACE = new Labour(Labour.Kind.BREAK, NEXT.up(), 10);
  private static final Labour HOIST = new Labour(Labour.Kind.PLACE, STAND, 4);
  private static final List<BodyCommand> CHOSEN =
      List.of(
          new BodyCommand.CancelUse(),
          new BodyCommand.SelectSlot(0),
          new BodyCommand.Attack(new CombatantId(2)),
          new BodyCommand.MoveToward(new Vec3(9, 3, 9), true),
          new BodyCommand.Look(0, 0));

  private static final ReflexState IDLE = ReflexState.initial(Facing.SOUTH);

  private final BlockGrid ground =
      BlockGrid.of(
          new GridBounds(new BlockPos(0, 0, 0), 16, 16, 16),
          (x, y, z) -> y < 3 || x == 6 ? Block.SOLID : Block.AIR);

  private static Toil toil(BlockPos from, List<Step> steps, Labour cleared) {
    return new Toil(0, from, steps, Optional.of(cleared));
  }

  private static Step step(BlockPos to, Hop hop, Labour... labour) {
    return new Step(to, new Waypoint(to.feet(), hop), 5, List.of(labour));
  }

  private static CombatantView body(Vec3 at) {
    return Fixtures.combatant(1, Fixtures.RED, at);
  }

  private Shift shift(Toil toil, Vec3 at, CombatantView... enemies) {
    return Shift.of(
        Optional.of(toil),
        Decision.idle(new CombatantId(1), 1, 0),
        new Shift.Body(body(at), new Percept(PerceptionState.EMPTY, List.of(enemies), 1), 0),
        ground.publish());
  }

  private Shift at(Percept percept, int life) {
    return Shift.of(
        Optional.of(through()),
        Decision.idle(new CombatantId(1), 1, 0),
        new Shift.Body(body(STAND.feet()), percept, life),
        ground.publish());
  }

  private static List<BodyCommand> commands(Shift shift) {
    return shift.over(IDLE, new Reflex.Step(IDLE, CHOSEN)).commands();
  }

  private static Toil through() {
    return toil(STAND, List.of(step(NEXT, Hop.WALK, FACE)), FACE);
  }

  @Test
  void itPutsEverythingElseDownAndFacesItsWork() {
    var shift = shift(through(), STAND.feet());
    assertThat(shift.decision().waypoints()).isEmpty();
    var commands = commands(shift);
    assertThat(commands).first().isEqualTo(new BodyCommand.CancelUse());
    assertThat(commands).contains(new BodyCommand.Break(FACE.cell()), new BodyCommand.Stop());
    assertThat(commands)
        .noneMatch(command ->
            command instanceof BodyCommand.Attack
                || command instanceof BodyCommand.SelectSlot
                || command instanceof BodyCommand.MoveToward);
    assertThat(commands).filteredOn(BodyCommand.Look.class::isInstance).hasSize(1);
  }

  @Test
  void anEnemyUponItComesFirst() {
    var near = Fixtures.combatant(2, Fixtures.BLUE, STAND.feet().plus(-2, 0, 0));
    assertThat(commands(shift(through(), STAND.feet(), near))).isEqualTo(CHOSEN);
    var far = Fixtures.combatant(2, Fixtures.BLUE, STAND.feet().plus(-5, 0, 0));
    assertThat(commands(shift(through(), STAND.feet(), far)))
        .contains(new BodyCommand.Break(FACE.cell()));
  }

  @Test
  void itWalksNoFurtherThanItsWork() {
    var from = new BlockPos(3, 3, 5);
    var toil =
        toil(
            from,
            List.of(
                step(new BlockPos(4, 3, 5), Hop.WALK),
                step(STAND, Hop.WALK),
                step(NEXT, Hop.WALK, FACE)),
            FACE);
    var shift = shift(toil, from.feet());
    assertThat(shift.decision().waypoints()).hasSize(2);
    assertThat(commands(shift)).isEqualTo(CHOSEN);
    ground.set(FACE.cell(), Block.AIR);
    assertThat(shift(toil, STAND.feet()).decision().waypoints()).as("all of it").hasSize(3);
  }

  @Test
  void itWaitsUntilItMayGoOn() {
    var other = new Labour(Labour.Kind.BREAK, NEXT, 10);
    var shift = shift(toil(STAND, List.of(step(NEXT, Hop.WALK, FACE)), other), STAND.feet());
    assertThat(commands(shift))
        .containsExactly(new BodyCommand.CancelUse(), new BodyCommand.Stop());
  }

  @Test
  void itStepsUpToItsWorkFromBesideIt() {
    assertThat(commands(shift(through(), STAND.feet().plus(-0.7, 0, 0))))
        .contains(new BodyCommand.MoveToward(STAND.feet(), false));
  }

  @Test
  void itJumpsAndPutsABlockWhereItStood() {
    var toil = toil(STAND, List.of(step(STAND.up(), Hop.JUMP, HOIST)), HOIST);
    assertThat(commands(shift(toil, STAND.feet()))).contains(new BodyCommand.Jump(false));
    assertThat(commands(shift(toil, STAND.feet().plus(0, 0.7, 0))))
        .doesNotContain(new BodyCommand.Place(STAND));
    assertThat(commands(shift(toil, STAND.feet().plus(0, 1.1, 0))))
        .contains(new BodyCommand.Place(STAND));
  }

  @Test
  void anotherLifesWorkIsNotItsOwn() {
    var old = new Toil(7, STAND, through().steps(), Optional.of(FACE));
    assertThat(commands(shift(old, STAND.feet()))).isEqualTo(CHOSEN);
  }

  @Test
  void aBeastUponItComesFirst() {
    for (var kind : SummonView.Kind.values()) {
      var at = STAND.feet().plus(-2, 0, 0);
      var beast = new SummonView(new CombatantId(7), kind, Fixtures.BLUE, at, Vec3.ZERO, 14);
      var seen = new Percept(PerceptionState.EMPTY, List.of(), 1, List.of(beast));
      assertThat(commands(at(seen, 0))).as("%s", kind).isEqualTo(CHOSEN);
    }
  }

  /** What was decided for the old one is followed until there is something newer. */
  @Test
  void aNewBodyDoesNotGoOnWithTheWorkOfTheOldOne() {
    var seen = new Percept(PerceptionState.EMPTY, List.of(), 1);
    assertThat(commands(at(seen, 0))).contains(new BodyCommand.Break(FACE.cell()));
    assertThat(commands(at(seen, 1))).isEqualTo(CHOSEN);
  }

  @Test
  void aDrawnBowIsLoweredAndNotLoosedAtItsWork() {
    var loosed = List.<BodyCommand>of(new BodyCommand.Sneak(false), new BodyCommand.ReleaseUse());
    var step =
        shift(through(), STAND.feet()).over(IDLE.withDrawStart(5), new Reflex.Step(IDLE, loosed));
    assertThat(step.commands())
        .contains(new BodyCommand.CancelUse(), new BodyCommand.Sneak(false))
        .doesNotContain(new BodyCommand.ReleaseUse());
    assertThat(step.state().isDrawing()).isFalse();
  }

  @Test
  void itDoesNotTakeItselfToBeDrawingABowItCouldNotRaise() {
    var raised = List.<BodyCommand>of(new BodyCommand.StartUse());
    var step =
        shift(through(), STAND.feet()).over(IDLE, new Reflex.Step(IDLE.withDrawStart(5), raised));
    assertThat(step.commands()).doesNotContain(new BodyCommand.StartUse());
    assertThat(step.state().isDrawing()).isFalse();
  }

  @Test
  void whatItEatsGoesDown() {
    var eaten = List.<BodyCommand>of(new BodyCommand.ReleaseUse());
    var step = shift(through(), STAND.feet()).over(IDLE, new Reflex.Step(IDLE, eaten));
    assertThat(step.commands()).contains(new BodyCommand.ReleaseUse());
  }
}
