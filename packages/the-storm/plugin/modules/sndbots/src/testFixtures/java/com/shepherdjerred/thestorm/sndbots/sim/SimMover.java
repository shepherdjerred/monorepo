package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ActiveJump;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.FinalLandingRisk;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MotionRecovery;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementMotor;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.RunUpSafety;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.SwimmingMotion;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.JumpLaunch;
import java.util.Optional;

/**
 * Takes a fighter's steps the way the server's bodies do: every step a plan, a fight or a recovery
 * asks for is checked against the blocks as they are now, and refused when it would end badly.
 */
final class SimMover {

  private static final long FLIGHT_TICKS = 60;
  private static final double WALK_AHEAD = 0.9;

  private final BlockGrid blocks;
  private final SimPhysics physics;

  SimMover(BlockGrid blocks) {
    this.blocks = blocks;
    this.physics = new SimPhysics(new GridGround(blocks));
  }

  /** One proposed step. */
  private record Step(Vec3 at, boolean sprint, Hop hop, Optional<JumpLaunch> runUp) {}

  /** A step being checked: whose, when, and what is around. */
  private record Check(SimFighter bot, long tick, GridTerrain terrain) {
    Vec3 from() {
      return bot.body.pos;
    }
  }

  /** Falls, slides and collides for a tick. */
  void settle(SimFighter bot, long tick) {
    physics.move(bot.body, tick);
  }

  boolean stands(SimBody body) {
    return GridTerrain.stands(blocks, body.pos);
  }

  /** Follows {@code movement}; returns whether the body steers the way it was asked. */
  boolean move(SimFighter bot, BodyCommand.MoveToward movement, long tick) {
    var check = new Check(bot, tick, new GridTerrain(blocks, bot.body.pos));
    var step = MotionRecovery.tick(bot.motion, check.from(), movement.waypoint(), tick);
    bot.motion = step.state();
    var recovering = step.state().escapingUntil() > tick;
    var reason =
        recovering
            ? escape(check, movement)
            : take(
                check, new Step(step.destination(), movement.sprint(), movement.hop(), runUp(bot)));
    if (step.jump() && !reason.refused()) jump(bot, tick);
    var redirected = reason == MovementSafety.Reason.REDIRECTED;
    if (reason.refused() || redirected || step.replan()) bot.requestRecovery(tick);
    return !recovering && (redirected || reason == MovementSafety.Reason.CLEAR);
  }

  private static Optional<JumpLaunch> runUp(SimFighter bot) {
    return bot.reflex
        .activeJump()
        .filter(active -> active.stage() == ActiveJump.Stage.RUN_UP)
        .flatMap(active -> active.waypoint().launch());
  }

  /** Takes the first step out of a tight spot that the blocks allow. */
  private MovementSafety.Reason escape(Check check, BodyCommand.MoveToward movement) {
    var reason = MovementSafety.Reason.BLOCKED;
    for (var target :
        MotionRecovery.escapes(check.bot().motion, check.from(), movement.waypoint())) {
      reason = take(check, new Step(target, movement.sprint(), Hop.WALK, Optional.empty()));
      if (!reason.refused()) return reason;
    }
    return reason;
  }

  private MovementSafety.Reason take(Check check, Step asked) {
    var bot = check.bot();
    var terrain = check.terrain();
    var position = check.from();
    if (terrain.submerged(position) || terrain.climbable(position)) bot.body.fallDistance = 0;
    var bank = bankExit(check, asked);
    var step = bank.map(at -> new Step(at, asked.sprint(), Hop.JUMP, asked.runUp())).orElse(asked);
    var grounded = stands(bot.body) || terrain.grounded(position);
    if (grounded || step.hop() != Hop.WALK) bot.body.hopping = false;
    var candidate = new SimFighter.Flight(position, step.at(), step.hop(), check.tick());
    bot.flight = bot.flight.filter(flight -> !grounded && continues(flight, candidate));
    var checked = judge(check, step);
    if (checked.reason() == MovementSafety.Reason.CLEAR
        && bot.flight.isEmpty()
        && leaves(step.hop())) bot.flight = Optional.of(candidate);
    if (checked.reason().refused()
        && step.hop() == Hop.WALK
        && !grounded
        && !terrain.submerged(position)
        && !terrain.climbable(position)) return checked.reason();
    var heading = checked.destination().map(to -> to.minus(position)).orElse(Vec3.ZERO);
    bot.body.sprinting = step.sprint() && !heading.horizontal().isZero();
    steer(bot.body, heading, step.hop());
    if (terrain.submerged(position)) {
      swim(check, step.hop(), bank.isPresent() && checked.destination().isPresent());
    }
    return checked.reason();
  }

  private static Optional<Vec3> bankExit(Check check, Step step) {
    var down =
        (step.hop() == Hop.SWIM || step.hop() == Hop.DROP) && step.at().y() < check.from().y();
    return check.terrain().submerged(check.from()) && !down
        ? check.terrain().bankExit(check.from(), step.at())
        : Optional.empty();
  }

  private static boolean continues(SimFighter.Flight flight, SimFighter.Flight next) {
    return flight.target().equals(next.target())
        && flight.hop() == next.hop()
        && next.started() - flight.started() <= FLIGHT_TICKS;
  }

  private static boolean leaves(Hop hop) {
    return hop == Hop.LEAP || hop == Hop.DROP || hop == Hop.JUMP;
  }

  private MovementSafety.Result judge(Check check, Step step) {
    var checked =
        step.runUp().isPresent()
            ? runUp(check, step, step.runUp().orElseThrow())
            : MovementSafety.choose(
                check.terrain(),
                new MovementSafety.Request(
                    check.from(),
                    step.at(),
                    step.hop(),
                    check.bot().flight.map(SimFighter.Flight::origin)));
    var to = checked.destination();
    return to.isPresent() && !survives(check, to.orElseThrow(), step.hop())
        ? new MovementSafety.Result(Optional.empty(), MovementSafety.Reason.UNSAFE_LANDING)
        : checked;
  }

  private MovementSafety.Result runUp(Check check, Step step, JumpLaunch launch) {
    var control =
        new MovementMotor.Control(
            step.at().minus(check.from()), step.sprint(), true, slowdown(check.bot().body));
    var next = MovementMotor.steer(check.bot().body.velocity, control);
    var projected = check.from().plus(next.horizontal());
    var safe =
        step.hop() == Hop.WALK
            && stands(check.bot().body)
            && RunUpSafety.permits(check.terrain(), launch, check.from(), projected);
    return safe
        ? new MovementSafety.Result(Optional.of(projected), MovementSafety.Reason.CLEAR)
        : new MovementSafety.Result(Optional.empty(), MovementSafety.Reason.BLOCKED);
  }

  private static double slowdown(SimBody body) {
    if (body.usingItem) return 0.2;
    return body.sneaking ? 0.3 : 1;
  }

  private boolean survives(Check check, Vec3 asked, Hop hop) {
    var terrain = check.terrain();
    var body = check.bot().body;
    if (hop == Hop.CLIMB) {
      if (terrain.climbable(body.pos)
          || terrain.climbable(asked)
          || terrain.climbable(asked.plus(0, -1, 0))) return true;
      if (!terrain.supported(asked, 0.1)) return false;
    }
    var goal = hop == Hop.WALK ? ahead(body.pos, asked) : asked;
    var contact = terrain.contact(goal);
    var jumping = stands(body) && (hop == Hop.LEAP || hop == Hop.JUMP);
    var speed = jumping ? Math.max(body.velocity.y(), MovementMotor.JUMP_SPEED) : body.velocity.y();
    var ticks = (long) Math.ceil(body.pos.horizontalDistance(contact) / MovementMotor.WALK_SPEED);
    return FinalLandingRisk.permits(
        new FinalLandingRisk.Descent(
            body.pos.y() - contact.y(), speed, terrain.landing(goal), ticks),
        body.view(check.tick()).traversal(),
        body.health,
        check.tick());
  }

  private static Vec3 ahead(Vec3 from, Vec3 to) {
    var direction = to.minus(from).horizontal();
    return direction.isZero()
        ? to
        : from.plus(direction.normalized().scale(Math.min(WALK_AHEAD, direction.length())));
  }

  /** Steers with the server's idea of who is on the ground: what is under the body's middle. */
  private void steer(SimBody body, Vec3 heading, Hop hop) {
    var resting = body.onGround;
    body.onGround = stands(body);
    physics.steer(body, heading, hop);
    body.onGround = resting;
  }

  private static void swim(Check check, Hop hop, boolean leaving) {
    var body = check.bot().body;
    var height = body.heading.y();
    var diving = hop == Hop.SWIM || (hop == Hop.DROP && height < 0);
    body.velocity =
        diving
            ? SwimmingMotion.directed(body.velocity, height, leaving)
            : SwimmingMotion.buoyancy(
                body.velocity, body.pos.y(), check.terrain().waterSurface(body.pos), leaving);
  }

  void stop(SimFighter bot) {
    bot.motion = MotionRecovery.State.INITIAL;
    bot.flight = Optional.empty();
    bot.body.hopping = false;
    bot.body.sprinting = false;
    steer(bot.body, Vec3.ZERO, Hop.WALK);
  }

  void jump(SimFighter bot, long tick) {
    if (!stands(bot.body)) return;
    bot.body.onGround = true;
    physics.jump(bot.body, tick);
  }

  void hop(SimFighter bot, long tick) {
    if (!stands(bot.body)) return;
    bot.body.onGround = true;
    physics.hop(bot.body, tick);
  }
}
