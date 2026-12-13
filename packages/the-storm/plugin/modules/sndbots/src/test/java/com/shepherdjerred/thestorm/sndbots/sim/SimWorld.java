package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.snd.domain.combat.Knockback;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Levers;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Perception;
import com.shepherdjerred.thestorm.sndbots.domain.perception.SenseContext;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Quirk;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.record.TraceHash;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.BowSolver;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Loadout;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Reflex;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexContext;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexInput;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Situation;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Tactics;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.TacticsContext;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.SharedSighting;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotFit;
import com.shepherdjerred.thestorm.sndbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamBrain;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombId;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombOwner;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Stance;
import com.shepherdjerred.thestorm.sndbots.domain.world.Stimulus;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.function.Predicate;

/**
 * A tiny headless Search and Destroy: builds a {@link WorldSnapshot} each tick, runs every bot's
 * perception, think and reflex steps, applies the body commands with block-collision movement, old
 * combat rules (iron sword, 1.8 armor, 18-tick hit delay) and the bomb rules, and hashes every
 * decision so two runs with one seed can be compared.
 */
final class SimWorld {

  static final double WALK_SPEED = 0.2158;
  static final double SPRINT_SPEED = 0.2806;
  static final int HIT_DELAY_TICKS = 18;
  static final double SWORD_DAMAGE = 6;
  static final int THINK_PERIOD = 8;
  static final int TEAM_PERIOD = 20;

  /** rwf's hit window: a victim takes no second hit this many ticks after a full one. */
  static final int RWF_HIT_WINDOW_TICKS = 10;

  /** A loosed arrow's damage at full draw, before armour (a vanilla bow's 3 blocks a tick, x2). */
  static final double ARROW_DAMAGE = 6;

  /** How long an arrow flies before the sim drops it. */
  private static final int ARROW_LIFE_TICKS = 200;

  /** Where a combatant enters the match. */
  record Spawn(int id, TeamId team, Kit kit, Vec3 pos) {}

  /** Which rules hits follow. */
  enum Combat {
    /** The sim's original rules: an 18-tick hit delay, a half-block shove and no arrows. */
    LEGACY,
    /**
     * rwf's 1.8 rules: a {@link #RWF_HIT_WINDOW_TICKS} hit window, rwf's knockback with a level for
     * a sprinting attacker, and arrows that fly, strike and push.
     */
    RWF
  }

  /** An arrow in flight, loosed from its shooter's eye. */
  static final class Arrow {
    final SimBody shooter;
    final double damage;
    final long loosed;
    Vec3 pos;
    Vec3 vel;

    Arrow(SimBody shooter, Vec3 vel, double damage, long loosed) {
      this.shooter = shooter;
      this.pos = shooter.pos.plus(0, CombatantView.EYE_HEIGHT, 0);
      this.vel = vel;
      this.damage = damage;
      this.loosed = loosed;
    }
  }

  final NavArtifact nav;
  final SimPhysics physics;
  final long seed;
  final SplittableRandom random;
  final Map<CombatantId, SimBody> bodies = new LinkedHashMap<>();
  final Map<BombId, SimBomb> bombs = new LinkedHashMap<>();
  final Map<TeamId, Blackboard> boards = new HashMap<>();
  final Map<TeamId, Strategy> strategies = new HashMap<>();
  long tick;
  long poisonStart = -1;
  Combat combat = Combat.LEGACY;
  final List<Arrow> arrows = new ArrayList<>();

  /** Whether bots skip the think step and always fight the nearest enemy where they stand. */
  boolean engageOnly;

  TraceHash hash = TraceHash.EMPTY;
  private List<Stimulus> stimuli = new ArrayList<>();

  SimWorld(NavArtifact nav, long seed) {
    this.nav = nav;
    this.physics = new SimPhysics(nav);
    this.seed = seed;
    this.random = new SplittableRandom(seed);
  }

  SimBody addBot(Spawn spawn, double skill) {
    return addBot(spawn, LeverCurves.at(skill), new Style(0.5, 0.5, 0.6, 0.5));
  }

  SimBody addBot(Spawn spawn, Levers levers, Style style) {
    return addBot(spawn, new Persona(levers, style, Archetype.TACTICIAN, Set.of()));
  }

  /**
   * Who a bot is.
   *
   * @param levers how well it plays
   * @param style how it likes to play
   * @param archetype what kind of player it is
   * @param quirks its habits
   */
  record Persona(Levers levers, Style style, Archetype archetype, Set<Quirk> quirks) {}

  /** A bot playing as {@code persona}. */
  SimBody addBot(Spawn spawn, Persona persona) {
    var levers = persona.levers();
    var style = persona.style();
    var archetype = persona.archetype();
    var quirks = persona.quirks();
    var body = new SimBody(spawn);
    body.bot = true;
    body.levers = levers;
    body.style = style;
    body.archetype = archetype;
    body.quirks = Set.copyOf(quirks);
    body.perceiver =
        new Perception(new SenseContext(nav.grid(), nav.graph(), nav.regions(), body.levers));
    body.reflexContext =
        new ReflexContext(
            nav,
            body.levers,
            Loadout.standard(spawn.kit()),
            ReflexContext.Habits.of(archetype, quirks));
    body.tacticsContext =
        new TacticsContext(
            nav,
            body.levers,
            body.style,
            spawn.kit(),
            archetype,
            quirks,
            seed ^ (spawn.id() * 0x9E3779B97F4A7C15L),
            null);
    bodies.put(body.id, body);
    return body;
  }

  /** A combatant with no brain that stands where put until the scenario moves it. */
  SimBody addScripted(Spawn spawn) {
    var body = new SimBody(spawn);
    body.disguised = spawn.kit() == com.shepherdjerred.thestorm.sndbots.domain.world.Kit.SPY;
    bodies.put(body.id, body);
    return body;
  }

  SimBomb addBomb(int id, TeamId owner, BlockPos cell) {
    var bomb = new SimBomb(new BombId(id), new BombOwner.Team(owner), cell.center());
    bombs.put(bomb.id, bomb);
    return bomb;
  }

  /** A nuke nobody owns at {@code cell}. */
  SimBomb addNuke(int id, BlockPos cell) {
    var bomb = new SimBomb(new BombId(id), new BombOwner.Nuke(), cell.center());
    bombs.put(bomb.id, bomb);
    return bomb;
  }

  void setStrategy(TeamId team, Strategy strategy) {
    strategies.put(team, strategy);
  }

  void startPoisonAt(long startTick) {
    poisonStart = startTick;
  }

  SimBody body(int id) {
    return bodies.get(new CombatantId(id));
  }

  SimBomb bomb(int id) {
    return bombs.get(new BombId(id));
  }

  /** Steps until {@code until} holds or {@code maxTicks} pass; returns the ticks run. */
  int run(int maxTicks, Predicate<SimWorld> until) {
    for (var i = 0; i < maxTicks; i++) {
      if (until.test(this)) {
        return i;
      }
      step();
    }
    return maxTicks;
  }

  Optional<TeamId> winner() {
    var alive = new ArrayList<TeamId>();
    for (var body : bodies.values()) {
      if (body.alive && !alive.contains(body.team)) {
        alive.add(body.team);
      }
    }
    return alive.size() == 1 ? Optional.of(alive.getFirst()) : Optional.empty();
  }

  /** A scripted attacker lands a hit on {@code victim}, as a Spy revealing itself would. */
  void scriptedHit(int attacker, int victim) {
    damage(bodies.get(new CombatantId(attacker)), bodies.get(new CombatantId(victim)));
  }

  void step() {
    tick++;
    var snapshot = snapshot();
    stimuli = new ArrayList<>();
    for (var body : bodies.values()) {
      body.previousPos = body.pos;
    }
    teams(snapshot);
    for (var body : bodies.values()) {
      if (body.bot && body.alive) {
        brain(body, snapshot);
      }
    }
    for (var body : bodies.values()) {
      if (body.alive) {
        move(body);
      }
    }
    flyArrows();
    holdFuses();
    tickBombs();
    poison();
  }

  /**
   * A raised fuse in reach keeps the sim bomb's clock alive, the way a held click does on the
   * server. Like the server, a hold only continues an attempt its side already started with a tap.
   */
  private void holdFuses() {
    for (var body : bodies.values()) {
      if (!body.alive || !body.usingItem || body.reflexContext == null) {
        continue;
      }
      if (body.heldSlot != body.reflexContext.loadout().fuseSlot()) {
        continue;
      }
      var eye = body.pos.plus(0, CombatantView.EYE_HEIGHT, 0);
      bombs.values().stream()
          .filter(bomb -> bomb.pos.distance(eye) <= 3.5)
          .findFirst()
          .filter(bomb -> bomb.underWayFor(body.team))
          .ifPresent(bomb -> bomb.click(body.id, body.team, tick, lastAlive(body)));
    }
  }

  private boolean lastAlive(SimBody body) {
    return bodies.values().stream()
        .noneMatch(other -> other.alive && other.team.equals(body.team) && other != body);
  }

  private void tickBombs() {
    for (var bomb : bombs.values()) {
      var before = bomb.exploded();
      bomb.tick(tick);
      if (!before && bomb.exploded()) {
        killOwners(bomb);
      }
    }
  }

  private void killOwners(SimBomb bomb) {
    for (var body : bodies.values()) {
      if (bomb.view().threatens(body.team)) {
        body.hurt(1000, tick);
      }
    }
  }

  WorldSnapshot snapshot() {
    var poison =
        poisonStart >= 0 && tick >= poisonStart
            ? PoisonView.startedAt(poisonStart, (tick - poisonStart) / 1200.0)
            : PoisonView.NONE;
    return new WorldSnapshot(
        tick,
        MatchPhase.LIVE,
        bodies.values().stream().map(body -> body.view(tick)).toList(),
        bombs.values().stream().map(SimBomb::view).toList(),
        poison,
        nav.mapId(),
        stimuli,
        List.of(),
        List.of(),
        List.of(),
        List.of());
  }

  private void teams(WorldSnapshot snapshot) {
    for (var team : bodies.values().stream().map(body -> body.team).distinct().toList()) {
      var board =
          boards.computeIfAbsent(
              team, t -> Blackboard.open(t, strategies.getOrDefault(t, Strategy.RUSH)));
      var bots =
          bodies.values().stream().filter(b -> b.bot && b.team.equals(team) && b.alive).toList();
      var assigned = board.plan().assignment();
      var unassigned = bots.stream().anyMatch(b -> !assigned.containsKey(b.id));
      if ((tick % TEAM_PERIOD == 1 || unassigned) && !bots.isEmpty()) {
        var members = new HashMap<CombatantId, SlotFit.Member>();
        for (var bot : bots) {
          members.put(
              bot.id, new SlotFit.Member(bot.archetype, bot.quirks, bot.roleWeights, bot.kit));
        }
        var views = bots.stream().map(b -> b.view(tick)).toList();
        board =
            TeamBrain.tick(
                board, new TeamBrain.TeamSituation(nav, snapshot, views, members), random);
      }
      boards.put(team, board);
    }
  }

  private void brain(SimBody body, WorldSnapshot snapshot) {
    var self = snapshot.require(body.id);
    var percept = body.perceiver.perceive(body.perception, self, snapshot, random);
    body.perception = percept.state();
    body.seesEnemy = !percept.visible().isEmpty();
    body.nearestSeen =
        percept.nearestVisible().map(view -> view.pos().distance(self.pos())).orElse(-1.0);
    share(body, percept);
    var board = boards.get(body.team);
    var role = board.roleOf(body.id).orElseThrow();
    if (engageOnly) {
      body.decision = Optional.of(engage(body, self, snapshot));
    } else if (body.decision.isEmpty() || (tick + body.id.value()) % THINK_PERIOD == 0) {
      var situation = new Situation(self, snapshot, percept, board, role);
      var thought = Tactics.think(body.tactics, situation, body.tacticsContext, random);
      boards.put(body.team, board.note(body.id, thought.note()));
      body.tactics = thought.state();
      body.decision = Optional.of(thought.decision());
      body.decisions.add(thought.decision());
      hash = hash.add(thought.trace()).add(thought.decision());
    }
    var input =
        ReflexInput.of(self, snapshot, body.decision.orElseThrow(), percept)
            .withGapples(body.gapples);
    var step = Reflex.tick(body.reflex, input, body.reflexContext, random);
    body.reflex = step.state();
    body.lastCommands.clear();
    body.lastCommands.addAll(step.commands());
    for (var command : step.commands()) {
      apply(body, command);
    }
  }

  /**
   * A standing order to fight the nearest living enemy where the bot stands, in place of the think
   * step: a footwork scenario whose fight must stay where it is put.
   */
  private Decision engage(SimBody body, CombatantView self, WorldSnapshot snapshot) {
    var enemy =
        snapshot.aliveEnemiesOf(self.team()).stream()
            .min(
                java.util.Comparator.comparingDouble(
                    (CombatantView other) -> other.pos().distance(self.pos())));
    return new Decision(
        body.id,
        Option.ENGAGE,
        enemy.map(CombatantView::id),
        List.of(),
        Stance.AGGRESSIVE,
        Optional.empty(),
        enemy.map(CombatantView::pos),
        Optional.empty(),
        "engage:fight",
        tick,
        1,
        Optional.empty());
  }

  private void share(SimBody body, Percept percept) {
    if (percept.visible().isEmpty()) {
      return;
    }
    var reports = new ArrayList<SharedSighting>();
    for (var seen : percept.visible()) {
      reports.add(new SharedSighting(seen.id(), seen.pos(), seen.vel(), tick, tick, body.id));
    }
    var board = boards.get(body.team);
    boards.put(body.team, board.share(reports, body.levers.coordination(), tick, random));
  }

  void apply(SimBody body, BodyCommand command) {
    switch (command) {
      case BodyCommand.Look(var yaw, var pitch) -> body.look = new Facing(yaw, pitch);
      case BodyCommand.MoveToward(var waypoint, var sprint, var hop) -> {
        body.moveTarget = Optional.of(waypoint);
        body.sprinting = sprint && body.traversal.maySprint();
        physics.steer(body, waypoint.minus(body.pos), hop);
      }
      case BodyCommand.Stop _ -> {
        body.moveTarget = Optional.empty();
        body.sprinting = false;
        physics.steer(body, Vec3.ZERO);
      }
      case BodyCommand.Jump(var hop) -> {
        if (hop) physics.hop(body, tick);
        else physics.jump(body, tick);
      }
      case BodyCommand.Sneak(var sneaking) -> body.sneaking = sneaking;
      case BodyCommand.SelectSlot(var slot) -> body.heldSlot = slot;
      case BodyCommand.Swing _ -> {}
      case BodyCommand.Attack(var target) -> attack(body, target);
      case BodyCommand.StartUse _ -> {
        body.usingItem = true;
        body.useStart = tick;
      }
      case BodyCommand.ReleaseUse _ -> release(body);
      case BodyCommand.CancelUse _ -> {
        body.usingItem = false;
        body.useStart = -1;
      }
      case BodyCommand.ClickBomb(var bombId) -> clickBomb(body, bombId);
      case BodyCommand.UseAbility _ -> {}
      case BodyCommand.UseKit use -> body.kitUses.add(use);
      case BodyCommand.UseStreak _ -> {}
      // Sim bodies carry the standard loadout, which has no steak.
      case BodyCommand.Consume _ -> throw new IllegalStateException("sim bodies carry no steak");
    }
  }

  private void attack(SimBody attacker, CombatantId targetId) {
    var target = bodies.get(targetId);
    if (target == null || !target.alive) {
      return;
    }
    attacker.attacksOn.merge(targetId, 1, Integer::sum);
    var hits = Reflex.hitTest(nav.grid(), attacker.view(tick), attacker.look, target.view(tick));
    var window = combat == Combat.RWF ? RWF_HIT_WINDOW_TICKS : HIT_DELAY_TICKS;
    if (!hits || (target.lastHurt >= 0 && tick - target.lastHurt < window)) {
      return;
    }
    damage(attacker, target);
  }

  private void damage(SimBody attacker, SimBody target) {
    var dealt = SWORD_DAMAGE * (1 - target.armor / 25.0);
    target.struck(attacker.id, tick, attacker.pos);
    target.hurt(dealt, tick, SimBody.Cause.MELEE);
    stimuli.add(Stimulus.hit(target.pos, tick, attacker.id, target.id));
    if (combat == Combat.RWF) {
      knock(target, attacker.pos, attacker.sprinting ? 1 : 0);
      if (attacker.sprinting) {
        // rwf ends a sprinting attacker's sprint and keeps 0.6 of its horizontal speed.
        attacker.sprinting = false;
        attacker.velocity = toSim(Knockback.sprintReset(toRwf(attacker.velocity)));
      }
      return;
    }
    var push = target.pos.minus(attacker.pos).horizontal();
    if (!push.isZero()) {
      var pushed = target.pos.plus(push.normalized().scale(0.5));
      if (passable(pushed)) {
        target.pos = pushed;
      }
    }
  }

  /** rwf's knockback on {@code victim} from a blow struck at {@code from}. */
  private void knock(SimBody victim, Vec3 from, int level) {
    if (!victim.alive) return;
    victim.velocity =
        toSim(
            Knockback.compute(
                Knockback.Params.hit(toRwf(from), toRwf(victim.pos), toRwf(victim.velocity), level),
                random));
    victim.onGround = false;
  }

  private static com.shepherdjerred.thestorm.snd.domain.geometry.Vec3 toRwf(Vec3 v) {
    return new com.shepherdjerred.thestorm.snd.domain.geometry.Vec3(v.x(), v.y(), v.z());
  }

  private static Vec3 toSim(com.shepherdjerred.thestorm.snd.domain.geometry.Vec3 v) {
    return new Vec3(v.x(), v.y(), v.z());
  }

  /** Looses a drawn bow under rwf's rules: vanilla's draw power along the look, from the eye. */
  private void loose(SimBody body) {
    var ranged = body.reflexContext.loadout().ranged();
    var drawn = Math.min(1.0, (tick - body.useStart) / (double) ranged.chargeTicks());
    var power = Math.min(1.0, (drawn * drawn + 2 * drawn) / 3);
    if (power < 0.1) return;
    var speed = ranged.projectileSpeed() * power;
    arrows.add(new Arrow(body, body.look.direction().scale(speed), ARROW_DAMAGE * power, tick));
    stimuli.add(Stimulus.by(Stimulus.Kind.BOW_SHOT, body.pos, tick, body.id));
  }

  /** Flies every arrow a tick with the bow solver's drag and gravity; strikes what it meets. */
  private void flyArrows() {
    for (var it = arrows.iterator(); it.hasNext(); ) {
      var arrow = it.next();
      var next = arrow.pos.plus(arrow.vel);
      var wall = nav.grid().raycast(arrow.pos, next, VoxelGrid.Layer.MOVEMENT);
      var reach = wall.isPresent() ? 0 : arrow.vel.length();
      var struck = struck(arrow, reach);
      if (struck.isPresent()) {
        var victim = struck.orElseThrow();
        if (victim.lastHurt < 0 || tick - victim.lastHurt >= RWF_HIT_WINDOW_TICKS) {
          victim.struck(arrow.shooter.id, tick, arrow.shooter.pos);
          victim.hurt(arrow.damage * (1 - victim.armor / 25.0), tick, SimBody.Cause.ARROW);
          stimuli.add(Stimulus.hit(victim.pos, tick, arrow.shooter.id, victim.id));
          knock(victim, victim.pos.minus(arrow.vel.horizontal()), 0);
        }
        it.remove();
        continue;
      }
      if (wall.isPresent() || tick - arrow.loosed > ARROW_LIFE_TICKS) {
        it.remove();
        continue;
      }
      arrow.pos = next;
      arrow.vel = arrow.vel.scale(BowSolver.DRAG).plus(0, -BowSolver.GRAVITY, 0);
    }
  }

  /** The first living enemy of the arrow's shooter its path meets within {@code reach}. */
  private Optional<SimBody> struck(Arrow arrow, double reach) {
    var direction = arrow.vel.normalized();
    SimBody first = null;
    var nearest = reach;
    for (var body : bodies.values()) {
      if (!body.alive || body.team.equals(arrow.shooter.team)) continue;
      var entry = body.view(tick).box().rayEntry(arrow.pos, direction);
      if (entry.isPresent() && entry.getAsDouble() <= nearest) {
        nearest = entry.getAsDouble();
        first = body;
      }
    }
    return Optional.ofNullable(first);
  }

  private void release(SimBody body) {
    var loadout = body.reflexContext == null ? null : body.reflexContext.loadout();
    if (combat == Combat.RWF
        && loadout != null
        && loadout.hasBow()
        && body.usingItem
        && body.heldSlot == loadout.bowSlot()) {
      loose(body);
    }
    var eating = loadout != null && body.heldSlot == loadout.gappleSlot() && body.gapples > 0;
    if (body.usingItem && eating && tick - body.useStart >= Reflex.EAT_TICKS) {
      body.health = Math.min(body.traversal.maxHealth(), body.health + 4);
      body.absorption = 4;
      body.gapples--;
      stimuli.add(Stimulus.by(Stimulus.Kind.EAT, body.pos, tick, body.id));
    }
    body.usingItem = false;
    body.useStart = -1;
  }

  private void clickBomb(SimBody body, BombId bombId) {
    var bomb = bombs.get(bombId);
    if (bomb == null || bomb.pos.distance(body.pos.plus(0, CombatantView.EYE_HEIGHT, 0)) > 3.5) {
      return;
    }
    var lastAlive =
        bodies.values().stream().noneMatch(b -> b.alive && b.team.equals(body.team) && b != body);
    bomb.click(body.id, body.team, tick, lastAlive);
    stimuli.add(Stimulus.by(Stimulus.Kind.FUSE_CLICK, bomb.pos, tick, body.id));
  }

  private void move(SimBody body) {
    if (!body.bot) body.moveTarget.ifPresent(target -> physics.steer(body, target.minus(body.pos)));
    physics.move(body, tick);
    if (body.sprinting && tick % 10 == 0) {
      stimuli.add(Stimulus.by(Stimulus.Kind.FOOTSTEP, body.pos, tick, body.id));
    }
  }

  private boolean passable(Vec3 point) {
    return !nav.grid().blocks(BlockPos.of(point), VoxelGrid.Layer.MOVEMENT);
  }

  private void poison() {
    if (poisonStart < 0 || tick < poisonStart) {
      return;
    }
    for (var body : bodies.values()) {
      if (!body.alive) {
        continue;
      }
      var nearOwnBomb =
          bombs.values().stream()
              .anyMatch(bomb -> bomb.owner.isTeam(body.team) && bomb.pos.distance(body.pos) <= 15);
      if (nearOwnBomb && tick % 20 == 0) {
        body.hurt(1, tick);
      } else if (tick % 200 == 0) {
        body.hurt(1, tick);
      }
    }
  }
}
