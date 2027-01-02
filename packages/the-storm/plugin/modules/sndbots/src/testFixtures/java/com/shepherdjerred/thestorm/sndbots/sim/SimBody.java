package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Levers;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Perception;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Quirk;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexContext;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexState;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.TacticsContext;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.TacticsState;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.Quiver;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import com.shepherdjerred.thestorm.sndbots.domain.world.TraversalState;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/** One combatant in the sim: a body with simple physics and, for bots, the three brain layers. */
final class SimBody {

  final CombatantId id;
  final TeamId team;
  final Kit kit;

  /** Whether the brain layers drive this body; scripted bodies only move when the test says. */
  boolean bot;

  Vec3 pos;
  Vec3 previousPos;
  Facing look = Facing.SOUTH;
  double health = 20;
  double absorption = 0;
  double armor = 15;
  boolean alive = true;
  int heldSlot = 0;
  boolean sprinting;
  boolean sneaking;
  boolean onGround = true;
  Vec3 velocity = Vec3.ZERO;

  /** Where the body last steered; a sprint jump boosts along it, as the Paper body does. */
  Vec3 heading = Vec3.ZERO;

  /** The velocity the last steering started from: a hop launches from it, as the Paper body. */
  Vec3 carried = Vec3.ZERO;

  /** Flying a hop it launched, with a player's air input until it lands. */
  boolean hopping;

  double fallDistance;
  TraversalState traversal = TraversalState.UNMODIFIED;
  boolean usingItem;

  /** A scripted archer's draw; a bot draws when it raises its bow slot. */
  boolean drawingBow;

  long useStart = -1;
  boolean invisible;
  boolean disguised;
  long lastHurt = -1;
  int gapples;

  /** What its bow has left to shoot. */
  Quiver quiver = Quiver.ENDLESS;

  Optional<Vec3> moveTarget = Optional.empty();
  long jumpTick = -100;

  Levers levers;
  Style style;
  Map<Role, Double> roleWeights = Map.of(Role.PLANT, 1.0, Role.ESCORT, 0.8, Role.DEFEND, 0.6);
  Archetype archetype = Archetype.TACTICIAN;
  Set<Quirk> quirks = Set.of();
  Perception perceiver;
  ReflexContext reflexContext;
  TacticsContext tacticsContext;
  PerceptionState perception = PerceptionState.EMPTY;
  TacticsState tactics = TacticsState.fresh(0);
  ReflexState reflex = ReflexState.initial(Facing.SOUTH);
  Optional<Decision> decision = Optional.empty();

  /** Whether the bot saw an enemy this tick, and how far the nearest was (-1 when none). */
  boolean seesEnemy;

  double nearestSeen = -1;

  final List<BodyCommand> lastCommands = new ArrayList<>();
  final Map<CombatantId, Integer> attacksOn = new HashMap<>();
  final List<Decision> decisions = new ArrayList<>();

  /** Every kit item the body was told to use. */
  final List<BodyCommand.UseKit> kitUses = new ArrayList<>();

  SimBody(SimWorld.Spawn spawn) {
    this.id = new CombatantId(spawn.id());
    this.team = spawn.team();
    this.kit = spawn.kit();
    this.pos = spawn.pos();
    this.previousPos = spawn.pos();
    this.gapples = spawn.kit().hasGapples() ? 3 : 0;
  }

  CombatantView view(long tick) {
    return new CombatantView(
        id,
        team,
        disguised,
        kit,
        alive,
        pos,
        pos.minus(previousPos),
        look.yaw(),
        look.pitch(),
        Math.clamp(health, 0, traversal.maxHealth()),
        absorption,
        armor,
        heldSlot,
        sprinting,
        onGround,
        usingItem,
        invisible,
        lastHurt,
        capabilities(),
        quiver,
        sneaking,
        kit.isInvisibleKit(),
        usingItem && (drawingBow || drawsBow()));
  }

  private boolean drawsBow() {
    return reflexContext != null
        && reflexContext.loadout().hasBow()
        && heldSlot == reflexContext.loadout().bowSlot();
  }

  private TraversalState capabilities() {
    return new TraversalState(
        traversal.maySprint(),
        traversal.safeFallDistance(),
        traversal.fallDamageMultiplier(),
        traversal.fallProtectionPoints(),
        traversal.resistanceAmplifier(),
        traversal.resistanceUntilTick(),
        traversal.noFallUntilTick(),
        traversal.slowFallingUntilTick(),
        gapples,
        traversal.regenerationAmplifier(),
        traversal.regenerationUntilTick(),
        traversal.jumpBoostAmplifier(),
        traversal.jumpBoostUntilTick(),
        traversal.maxHealth(),
        fallDistance);
  }

  /** What dealt a body's damage. */
  enum Cause {
    MELEE,
    ARROW,
    /** Landing from a fall. */
    FALL,
    /** Falling out of the world. */
    VOID,
    OTHER
  }

  /**
   * How a body died.
   *
   * @param cause what dealt the last damage
   * @param tick when
   * @param by who last struck it, if anyone did within {@link #CREDIT_TICKS}: rwf credits a fall or
   *     the void to whoever pushed the body
   * @param distance how far the striker stood when it struck the last blow, or -1 with nobody
   */
  record Death(Cause cause, long tick, Optional<CombatantId> by, double distance) {

    /** A fall or the void, rather than a weapon. */
    boolean offEdge() {
      return cause == Cause.FALL || cause == Cause.VOID;
    }
  }

  /** A fall or a drop into the void this soon after a blow is credited to the striker. */
  static final long CREDIT_TICKS = 100;

  /** How it died, once dead. */
  Optional<Death> death = Optional.empty();

  /** Who struck it last, when, and from how far. */
  Optional<CombatantId> struckBy = Optional.empty();

  long struckTick = -1;
  private double struckFrom = -1;

  /** Records a blow by {@code attacker} standing at {@code from}, for the death's credit. */
  void struck(CombatantId attacker, long tick, Vec3 from) {
    struckBy = Optional.of(attacker);
    struckTick = tick;
    struckFrom = from.distance(pos);
  }

  /** Applies {@code damage} through absorption, then health; returns whether it was fatal. */
  boolean hurt(double damage, long tick) {
    return hurt(damage, tick, Cause.OTHER);
  }

  /** Applies {@code damage} dealt by {@code cause}; returns whether it was fatal. */
  boolean hurt(double damage, long tick, Cause cause) {
    var fromAbsorption = Math.min(absorption, damage);
    absorption -= fromAbsorption;
    health -= damage - fromAbsorption;
    lastHurt = tick;
    if (health <= 0) {
      health = 0;
      alive = false;
      moveTarget = Optional.empty();
      var credited = struckTick >= 0 && tick - struckTick <= CREDIT_TICKS;
      death =
          Optional.of(
              new Death(
                  cause, tick, credited ? struckBy : Optional.empty(), credited ? struckFrom : -1));
      return true;
    }
    return false;
  }

  int attacksOn(CombatantId target) {
    return attacksOn.getOrDefault(target, 0);
  }

  double distanceTo(Vec3 other) {
    return pos.distance(other);
  }
}
