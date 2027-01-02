package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.app.DecisionBoard;
import com.shepherdjerred.thestorm.sndbots.app.Loadouts;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ActiveJump;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Loadout;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MotionRecovery;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexInput;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexState;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.FrozenWatch;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import com.shepherdjerred.thestorm.sndbots.domain.world.Quiver;
import java.util.List;
import java.util.Optional;
import java.util.SplittableRandom;
import java.util.UUID;

/** One automaton of a {@link SimBattle}: who it is, its body of the moment and what it is at. */
final class SimFighter {

  /** A swing or an arrow's target closer than this is a fight. */
  private static final double FIGHT = 5;

  /** A flight in progress, judged from where it set off. */
  record Flight(Vec3 origin, Vec3 target, Hop hop, long started) {}

  final UUID uuid;
  final String side;
  final BotProfile profile;
  final SplittableRandom random;
  final StuckClock stuck = new StuckClock();
  private final Loadout hands;
  SimBody body;
  ReflexState reflex = ReflexState.initial(Facing.SOUTH);
  MotionRecovery.State motion = MotionRecovery.State.INITIAL;
  FrozenWatch.State stillness = FrozenWatch.State.START;
  Optional<Flight> flight = Optional.empty();
  Stomach stomach = new Stomach();
  SimBattle.Arms arms = SimBattle.Arms.NOTHING;
  long lastSwing = -1;
  double lastDamage;
  Optional<Decision> decision = Optional.empty();
  boolean fighting;
  Optional<Journey> journey = Optional.empty();
  private boolean recoveryRequested;
  private long nextRecovery;

  SimFighter(UUID uuid, String side, BotProfile profile, long seed) {
    this.uuid = uuid;
    this.side = side;
    this.profile = profile;
    this.random = new SplittableRandom(seed);
    this.hands = Loadouts.rwf(profile.kit()).withKitItems(List.of()).withSteakSlot(-1);
    this.body = body(Vec3.ZERO);
    body.alive = false;
  }

  private SimBody body(Vec3 at) {
    return new SimBody(new SimWorld.Spawn(profile.id().value(), profile.team(), profile.kit(), at));
  }

  /** Puts it, frozen, on ground it can walk from. */
  void rescue(Vec3 feet) {
    body.pos = feet;
    body.previousPos = feet;
    stillness = FrozenWatch.State.START;
  }

  /** Starts a life at {@code at}, with nothing in its hands. */
  void live(Vec3 at) {
    body = body(at);
    body.gapples = 0;
    body.armor = 0;
    body.quiver = Quiver.of(0);
    reflex = ReflexState.initial(Facing.SOUTH);
    motion = MotionRecovery.State.INITIAL;
    stillness = FrozenWatch.State.START;
    flight = Optional.empty();
    stomach = new Stomach();
    arms = SimBattle.Arms.NOTHING;
    lastSwing = -1;
    lastDamage = 0;
    decision = Optional.empty();
    fighting = false;
    recoveryRequested = false;
    stuck.reset();
  }

  /** Keeps a jump that is really under way; one that {@code tick} was to begin is off. */
  void balk(long tick) {
    reflex =
        reflex.withActiveJump(
            reflex
                .activeJump()
                .filter(jump ->
                    jump.stage() != ActiveJump.Stage.AIRBORNE || jump.launchTick() != tick));
  }

  Loadout hands() {
    return hands;
  }

  /** What it can use now: no bow without arrows. */
  Loadout loadout() {
    return hands.hasBow() && body.quiver.arrows() == 0 ? hands.withoutRanged() : hands;
  }

  /** Asks for a new plan, at most once a second. */
  void requestRecovery(long tick) {
    if (tick < nextRecovery) return;
    recoveryRequested = true;
    nextRecovery = tick + MotionRecovery.STUCK_TICKS;
  }

  boolean takeRecoveryRequest() {
    var requested = recoveryRequested;
    recoveryRequested = false;
    return requested;
  }

  /** Where it has been sent, if anywhere. */
  Optional<Vec3> post(DecisionBoard board) {
    var plan = board.plans().get(profile.team());
    if (plan == null) return Optional.empty();
    var key = plan.assignment().get(profile.id());
    return plan.slots().stream().filter(slot -> slot.key().equals(key)).map(Slot::pos).findFirst();
  }

  /** Turns to where the last of {@code commands} to look says. */
  void look(List<BodyCommand> commands) {
    for (var command : commands) {
      if (command instanceof BodyCommand.Look(var yaw, var pitch)) {
        body.look = new Facing(yaw, pitch);
      }
    }
  }

  /** Notes what it is about to do. */
  void follow(ReflexInput input) {
    decision = Optional.of(input.decision());
    fighting =
        body.usingItem
            || input
                .target()
                .filter(target -> target.pos().distance(body.pos) <= FIGHT)
                .isPresent();
  }

  /** Whether it means to be somewhere else. */
  boolean bound() {
    return decision
        .filter(now -> !now.waypoints().isEmpty() || now.routeFailure().isPresent())
        .isPresent();
  }

  boolean posted() {
    return decision.filter(now -> now.option() == Option.HOLD_SLOT).isPresent();
  }

  Sighting.Activity activity() {
    if (stuck.stuck()) return Sighting.Activity.STUCK;
    if (fighting) return Sighting.Activity.FIGHTING;
    return bound() ? Sighting.Activity.MOVING : Sighting.Activity.HOLDING;
  }
}
