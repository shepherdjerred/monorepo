package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.ActionRefusal;
import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.app.Director;
import com.shepherdjerred.thestorm.sndbots.app.Loadouts;
import com.shepherdjerred.thestorm.sndbots.app.PersonalityStats;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Loadout;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MotionRecovery;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexState;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import java.util.Map;
import java.util.Optional;
import java.util.SplittableRandom;
import java.util.TreeMap;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * One bot the roster handed to the match, from draft to despawn: who it is, how it plays, and the
 * main-thread state its reflex layer carries between ticks. Main thread only.
 */
public final class BotBody {

  private final UUID uuid;
  private final Director.Drafted drafted;
  private Loadout loadout;
  private Kit kit;
  private @Nullable BotProfile profile;
  private ReflexState reflex = ReflexState.initial(Facing.SOUTH);
  private MotionRecovery.State motion = MotionRecovery.State.INITIAL;
  private SplittableRandom random = new SplittableRandom(0);
  private PersonalityStats.Tally tally = PersonalityStats.Tally.NONE;
  private long drawStart = -1;
  private int fullDrawTicks = BodyDriver.FULL_DRAW_TICKS;
  private Optional<ActionRefusal> lastRefusal = Optional.empty();
  private int refusals;
  private String planLabel = "-";
  private long decisionAge;
  private boolean recoveryRequested;
  private Optional<String> lastMovementProblem = Optional.empty();
  private long lastMovementProblemTick = -1;
  private long nextMovementRecovery;
  private int movementRecoveries;
  private final Map<String, Integer> movementProblemsThisLife = new TreeMap<>();
  private Optional<String> lastStuck = Optional.empty();
  private long lastStuckTick = -1;
  private long nextStreak;
  private long shieldUntil;
  private Optional<Vec3> crateWatch = Optional.empty();
  private long crateWatchUntil;
  private Optional<Vec3> crateSeen = Optional.empty();

  long shieldUntil() {
    return shieldUntil;
  }

  void shieldUntil(long tick) {
    shieldUntil = tick;
  }

  /**
   * A kit use waiting for the body to come to rest first (a horn's windup breaks on any step), and
   * the last tick it may wait to.
   */
  record Brace(BodyCommand.UseKit use, long until) {}

  private Optional<Brace> brace = Optional.empty();

  Optional<Brace> brace() {
    return brace;
  }

  void brace(Optional<Brace> waiting) {
    brace = waiting;
  }

  BotBody(UUID uuid, Director.Drafted drafted) {
    this.uuid = uuid;
    this.drafted = drafted;
    this.kit = drafted.kit();
    this.loadout = Loadouts.rwf(kit);
  }

  public UUID uuid() {
    return uuid;
  }

  public Director.Drafted drafted() {
    return drafted;
  }

  public String personalityId() {
    return drafted.personality().id();
  }

  public String name() {
    return drafted.personality().name();
  }

  /** The loadout of the kit the bot last played, for the slots it may hold. */
  public Loadout loadout() {
    return loadout;
  }

  /**
   * The loadout of {@code current}, the kit the bot plays now. A bot changes kits after the draft:
   * it tries kits in the lobby, a restricted pool falls back to the default and an admin can force
   * one, and a loadout fixed at the draft left such a bot never drawing the bow it carried (12 of
   * 16 bots forced onto crossbows fired nothing in eight minutes).
   */
  public Loadout loadout(Kit current) {
    if (current != kit) {
      kit = current;
      loadout = Loadouts.rwf(current);
    }
    return loadout;
  }

  /** The earliest tick the bot may call in its next killstreak reward. */
  long nextStreak() {
    return nextStreak;
  }

  void nextStreak(long tick) {
    nextStreak = tick;
  }

  /** Where a supply crate was called in, until it is looted or the watch expires. */
  Optional<Vec3> crateWatch() {
    return crateWatch;
  }

  long crateWatchUntil() {
    return crateWatchUntil;
  }

  /** The crate once it has appeared in a snapshot, so a fight can return to it. */
  Optional<Vec3> crateSeen() {
    return crateSeen;
  }

  void watchCrate(Vec3 at, long until) {
    crateWatch = Optional.of(at);
    crateWatchUntil = until;
    crateSeen = Optional.empty();
  }

  void seeCrate(Vec3 at) {
    crateSeen = Optional.of(at);
  }

  void clearCrateWatch() {
    crateWatch = Optional.empty();
    crateSeen = Optional.empty();
  }

  /** The match profile, once the bot has a team and the match is live. */
  public Optional<BotProfile> profile() {
    return Optional.ofNullable(profile);
  }

  void profile(BotProfile assigned, long seed) {
    profile = assigned;
    random = new SplittableRandom(seed);
    reflex = ReflexState.initial(Facing.SOUTH);
    motion = MotionRecovery.State.INITIAL;
    recoveryRequested = false;
    clearMovementProblems();
    tally = PersonalityStats.Tally.NONE;
    drawStart = -1;
    shieldUntil = 0;
    brace = Optional.empty();
    clearCrateWatch();
  }

  void leaveMatch() {
    profile = null;
    fullDrawTicks = BodyDriver.FULL_DRAW_TICKS;
    shieldUntil = 0;
    brace = Optional.empty();
    clearCrateWatch();
  }

  ReflexState reflex() {
    return reflex;
  }

  void reflex(ReflexState next) {
    reflex = next;
  }

  MotionRecovery.State motion() {
    return motion;
  }

  void motion(MotionRecovery.State next) {
    motion = next;
  }

  void requestRecovery() {
    recoveryRequested = true;
  }

  /**
   * Rate-limited navigation recovery keeps persistent failures visible without flooding thinkers.
   */
  void requestMovementRecovery(String reason, long tick) {
    movementProblemsThisLife.merge(reason.split(":", 2)[0], 1, Integer::sum);
    lastMovementProblem = Optional.of(reason);
    lastMovementProblemTick = tick;
    if (tick >= nextMovementRecovery) {
      requestRecovery();
      movementRecoveries++;
      nextMovementRecovery = tick + MotionRecovery.STUCK_TICKS;
    }
  }

  public Optional<String> lastMovementProblem() {
    return lastMovementProblem;
  }

  public long lastMovementProblemTick() {
    return lastMovementProblemTick;
  }

  /** The body's state the last time it refused or stalled on a step this life. */
  void noteStuck(String state, long tick) {
    lastStuck = Optional.of(state);
    lastStuckTick = tick;
  }

  public Optional<String> lastStuck() {
    return lastStuck;
  }

  public long lastStuckTick() {
    return lastStuckTick;
  }

  /** Ticks with each kind of movement problem this life (BLOCKED, STALLED, UNREACHABLE...). */
  public Map<String, Integer> movementProblemsThisLife() {
    return Map.copyOf(movementProblemsThisLife);
  }

  public int movementRecoveries() {
    return movementRecoveries;
  }

  private void clearMovementProblems() {
    lastMovementProblem = Optional.empty();
    lastMovementProblemTick = -1;
    nextMovementRecovery = 0;
    movementRecoveries = 0;
  }

  boolean takeRecoveryRequest() {
    var requested = recoveryRequested;
    recoveryRequested = false;
    clearMovementProblems();
    return requested;
  }

  /** The reflex layer's random source, deterministic per life. */
  SplittableRandom random() {
    return random;
  }

  /** A new life: the reflex starts over looking along {@code facing}. */
  void newLife(Facing facing) {
    movementProblemsThisLife.clear();
    lastStuck = Optional.empty();
    lastStuckTick = -1;
    reflex = ReflexState.initial(facing);
    motion = MotionRecovery.State.INITIAL;
    recoveryRequested = false;
    drawStart = -1;
    shieldUntil = 0;
    brace = Optional.empty();
  }

  public PersonalityStats.Tally tally() {
    return tally;
  }

  void tally(PersonalityStats.Tally next) {
    tally = next;
  }

  long drawStart() {
    return drawStart;
  }

  /** The ticks this bot's bow takes to reach full draw: vanilla's, or fewer with stat buffs. */
  public int fullDrawTicks() {
    return fullDrawTicks;
  }

  void fullDrawTicks(int ticks) {
    fullDrawTicks = ticks;
  }

  void drawStart(long tick) {
    drawStart = tick;
  }

  public Optional<ActionRefusal> lastRefusal() {
    return lastRefusal;
  }

  public int refusals() {
    return refusals;
  }

  void refused(ActionRefusal refusal) {
    lastRefusal = Optional.of(refusal);
    refusals++;
  }

  public String planLabel() {
    return planLabel;
  }

  public long decisionAge() {
    return decisionAge;
  }

  void followed(String label, long age) {
    planLabel = label;
    decisionAge = age;
  }
}
