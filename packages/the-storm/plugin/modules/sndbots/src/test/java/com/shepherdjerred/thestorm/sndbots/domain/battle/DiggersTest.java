package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.Boxes;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.RandomWorlds;
import com.shepherdjerred.thestorm.sndbots.domain.map.RouteResult;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.record.DecisionTrace;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Plan;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.PlanStep;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Situation;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.TacticsState;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Thought;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotKind;
import com.shepherdjerred.thestorm.sndbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamNote;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamPlan;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Stance;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/** Of two friends cut off from their posts one makes the way, and the other waits while it does. */
final class DiggersTest {
  private static final int FLOOR = 3;
  private static final int WALL = 30;
  private static final int SIZE = 96;
  private static final Vec3 POST = new Vec3(40.5, FLOOR, 60.5);

  /** So long after a digger has stopped a friend is at it. */
  private static final int SOON = 60;

  private static final CombatantId PLAYER = new CombatantId(8);

  private final BlockGrid ground =
      BlockGrid.of(
          new GridBounds(new BlockPos(0, 0, 0), SIZE, 12, SIZE),
          (x, y, z) -> y < FLOOR || (x == WALL && y < FLOOR + 4) ? Block.SOLID : Block.AIR);
  private final Bot first = new Bot(1, new Vec3(WALL - 0.5, FLOOR, 60.5));
  private final Bot second = new Bot(2, new Vec3(WALL - 0.5, FLOOR, 66.5));
  private final List<Bot> bots = List.of(first, second);
  private final Pilots pilots =
      new Pilots(
          ground::publish, new Surveyed.Chart(RandomWorlds.graph(ground.now()), 0), this::tools);
  private Optional<Vec3> enemy = Optional.empty();

  /** Whom the bots go along with, if anybody. */
  private Optional<Vec3> player = Optional.empty();

  private long tick;

  private static final class Bot {
    private final CombatantId id;
    private Vec3 feet;
    private Vec3 post = POST;
    private int blocks;
    private boolean alive = true;

    private Bot(int id, Vec3 feet) {
      this.id = new CombatantId(id);
      this.feet = feet;
    }

    private CombatantView body() {
      return Fixtures.combatant(id.value(), Fixtures.RED, feet);
    }
  }

  private record Work(int blocks) implements BlockWork {
    @Override
    public int breakTicks(int x, int y, int z) {
      return 10;
    }

    @Override
    public boolean falls(int x, int y, int z) {
      return false;
    }
  }

  private Optional<BlockWork> tools(CombatantId id) {
    return bots.stream()
        .filter(bot -> bot.alive && bot.id.equals(id))
        .findFirst()
        .map(bot -> new Work(bot.blocks));
  }

  private Situation situation(Bot bot) {
    var post = bot.post;
    var key = player.isEmpty() ? "post" : Slot.ownKey(bot.id, Slot.supportKey(PLAYER, 0));
    var kind = player.isEmpty() ? SlotKind.FLANK : SlotKind.ESCORT;
    var slot = new Slot(key, kind, Role.ROTATE, post, post, -1, -1, Optional.empty(), 0);
    var plan =
        new TeamPlan(
            Optional.of(Strategy.RUSH),
            Optional.of(post),
            Optional.empty(),
            List.of(),
            0.5,
            List.of(slot),
            Map.of(bot.id, slot.key()),
            0,
            Map.of(),
            -1,
            Optional.empty(),
            Set.of());
    var seen = enemy.stream().map(at -> Fixtures.combatant(9, Fixtures.BLUE, at)).toList();
    var friends =
        Stream.concat(
            bots.stream().filter(friend -> friend.alive).map(Bot::body),
            player.stream().map(at -> Fixtures.combatant(PLAYER.value(), Fixtures.RED, at)));
    var snapshot =
        new WorldSnapshot(
            tick,
            MatchPhase.LIVE,
            Stream.concat(seen.stream(), friends).toList(),
            List.of(),
            PoisonView.NONE,
            "made",
            List.of(),
            List.of(),
            List.of(),
            List.of(),
            List.of());
    return new Situation(
        bot.body(),
        snapshot,
        new Percept(PerceptionState.EMPTY, bot == first ? seen : List.of(), tick),
        Blackboard.open(Fixtures.RED, Strategy.RUSH).withPlan(plan, 0),
        Role.ROTATE);
  }

  private Thought lead(Bot bot, Vec3 goal) {
    var plan = Plan.of(Option.RESUPPLY, tick, new PlanStep.Route(goal, Stance.AGGRESSIVE));
    var state = TacticsState.fresh(1);
    state = new TacticsState(Optional.of(plan), tick, 1, 0, state.rewind(), state.memory());
    var decision = Decision.idle(bot.id, tick, 1).going(List.of(new Waypoint(goal, Hop.WALK)));
    var movement =
        new DecisionTrace.Movement(
            bot.feet, 0, true, Optional.empty(), DecisionTrace.Recovery.NONE);
    var trace =
        new DecisionTrace(bot.id, tick, List.of(), List.of(), Option.RESUPPLY, 1, 0, movement);
    return pilots.lead(new Thought(state, decision, trace, TeamNote.NONE), situation(bot));
  }

  /** Both think every five ticks for {@code ticks}, and neither does a stroke of work. */
  private void think(int ticks) {
    for (var end = tick + ticks; tick < end; tick += 5)
      for (var bot : bots) if (bot.alive) lead(bot, bot.post);
  }

  private boolean digs(Bot bot) {
    return pilots.toil(bot.id).isPresent();
  }

  /** One is at work and the other waits. */
  private void begin() {
    think(SOON);
    assertThat(digs(first)).as("the first").isTrue();
    assertThat(digs(second)).as("the second").isFalse();
  }

  @Test
  void aDiggerThatDiesIsReplaced() {
    begin();
    first.alive = false;
    think(SOON);
    assertThat(digs(second)).isTrue();
  }

  @Test
  void aDiggerSentElsewhereIsReplaced() {
    begin();
    first.post = new Vec3(10.5, FLOOR, 10.5);
    think(SOON);
    assertThat(digs(first)).isFalse();
    assertThat(digs(second)).isTrue();
  }

  @Test
  void aDiggerThatHasToFightIsReplacedAndDoesNotGoOnBesideItsFriend() {
    begin();
    enemy = Optional.of(first.feet.plus(-2, 0, 0));
    think(SOON);
    assertThat(digs(second)).isTrue();
    enemy = Optional.empty();
    think(SOON);
    assertThat(digs(first)).isFalse();
    assertThat(digs(second)).isTrue();
  }

  @Test
  void aDiggerThatIsDoneFightingGoesOnIfNobodyElseHasBegun() {
    begin();
    enemy = Optional.of(first.feet.plus(-2, 0, 0));
    lead(first, POST);
    enemy = Optional.empty();
    begin();
  }

  /** A bridge is the only way over, and it has nothing left to lay one with. */
  @Test
  void aDiggerOutOfBlocksIsReplaced() {
    Boxes.fill(
        ground, new BlockPos(WALL, 0, 0), new BlockPos(WALL + 7, FLOOR + 3, SIZE - 1), Block.AIR);
    first.blocks = 16;
    second.blocks = 16;
    begin();
    first.blocks = 0;
    think(SOON);
    assertThat(digs(first)).isFalse();
    assertThat(digs(second)).isTrue();
  }

  @Test
  void aDiggerThatGetsNowhereIsReplacedInTheEnd() {
    begin();
    think(300);
    assertThat(digs(first) && digs(second)).as("both at once").isFalse();
    assertThat(digs(second)).isTrue();
  }

  @Test
  void friendsFarAlongTheWallMakeAWayOfTheirOwn() {
    second.feet = new Vec3(WALL - 0.5, FLOOR, 10.5);
    think(SOON);
    assertThat(digs(first)).isTrue();
    assertThat(digs(second)).isTrue();
  }

  @Test
  void whoeverWaitsWalksAsSoonAsThereIsAWayElsewhere() {
    begin();
    Boxes.fill(ground, new BlockPos(WALL, FLOOR, 90), new BlockPos(WALL, FLOOR + 1, 90), Block.AIR);
    think(SOON);
    for (var bot : bots) {
      assertThat(digs(bot)).as("%s digs", bot.id).isFalse();
      var way = lead(bot, POST).decision().waypoints();
      assertThat(way).as("%s", bot.id).anyMatch(step -> step.pos().x() > WALL + 1);
    }
  }

  @Test
  void aPlaceNobodyCanWalkToIsARouteFailureAndNothingElseIs() {
    var goal = new Vec3(50.5, FLOOR, 30.5);
    first.post = new Vec3(10.5, FLOOR, 60.5);
    var thought = lead(first, goal);
    for (; thought.trace().movement().routeFailure().isEmpty(); tick += 5) {
      assertThat(tick).isLessThan(SOON);
      assertThat(thought.state().plan()).isPresent();
      thought = lead(first, goal);
    }
    assertThat(thought.trace().movement().routeFailure())
        .contains(RouteResult.Problem.DISCONNECTED);
    assertThat(thought.state().memory().excludes(goal, tick + 1)).isTrue();
    assertThat(thought.state().plan()).as("the plan to go there").isEmpty();
    assertThat(thought.decision().routeFailure()).as("it has a way to its post").isEmpty();
    assertThat(thought.decision().waypoints().getLast().pos().x()).isLessThan(WALL);

    var walk = lead(first, new Vec3(20.5, FLOOR, 60.5));
    assertThat(walk.trace().movement().routeFailure()).isEmpty();
    assertThat(walk.state().memory().blockedUntil()).isEmpty();
  }

  /**
   * It walks to its post meanwhile, and shells fall about it: finding a way there is one search.
   */
  @Test
  void aGoalThatStaysWhereNobodyCanWalkIsNotSearchedForAgain() {
    var goal = new Vec3(50.5, FLOOR, 30.5);
    first.post = new Vec3(10.5, FLOOR, 60.5);
    first.feet = new Vec3(WALL - 0.5, FLOOR, 30.5);
    for (; lead(first, goal).trace().movement().routeFailure().isEmpty(); tick += 5)
      assertThat(tick).isLessThan(SOON);
    var searches = pilots.tally().searches();
    for (var thought = 0; thought < 60; thought++, tick += 5) {
      ground.set(new BlockPos(2 + thought % 20, FLOOR - 1, 80 + thought / 20), Block.AIR);
      var way = lead(first, goal).decision().waypoints();
      if (!way.isEmpty()) first.feet = way.getFirst().pos();
      assertThat(pilots.tally().searches()).as("thought %d", thought).isEqualTo(searches);
    }
    assertThat(first.feet.distance(first.post)).isLessThan(2);
  }

  /** Puts a player where nobody can walk to, and has the bots go along with them. */
  private void standOnAPillar(BlockPos foot) {
    Boxes.fill(ground, foot, foot.offset(0, 4, 0), Block.SOLID);
    player = Optional.of(foot.offset(0, 5, 0).feet());
    for (var bot : bots) bot.post = player.orElseThrow();
  }

  /**
   * On the way to where it waits for its player the bridge is blown up before and behind it. What
   * it could get to until then is no answer: it is cut off on what is left, and has to build.
   */
  @Test
  void aBotLeftOnAPieceOfABridgeBuildsItsWayOff() {
    var far = WALL + 20;
    Boxes.fill(ground, new BlockPos(WALL, 0, 0), new BlockPos(far, FLOOR + 3, 58), Block.AIR);
    Boxes.fill(ground, new BlockPos(WALL, 0, 62), new BlockPos(far, FLOOR + 3, 95), Block.AIR);
    Boxes.fill(ground, new BlockPos(WALL, FLOOR, 59), new BlockPos(far, FLOOR + 3, 61), Block.AIR);
    standOnAPillar(new BlockPos(70, FLOOR, 60));
    second.alive = false;
    first.blocks = 64;
    think(2 * SOON);
    assertThat(digs(first)).isFalse();
    first.feet = new Vec3(WALL + 10.5, FLOOR, 60.5);
    Boxes.fill(ground, new BlockPos(WALL, 0, 59), new BlockPos(WALL + 7, 2, 61), Block.AIR);
    Boxes.fill(ground, new BlockPos(WALL + 13, 0, 59), new BlockPos(far, 2, 61), Block.AIR);
    think(2 * SOON);
    assertThat(digs(first)).isTrue();
  }

  /** In a shut room two blocks from its post, to which it can walk. */
  @Test
  void nobodyDigsToAnEnemyBesideItsPost() {
    Boxes.fill(ground, new BlockPos(20, FLOOR, 58), new BlockPos(24, FLOOR + 3, 62), Block.SOLID);
    Boxes.fill(ground, new BlockPos(22, FLOOR, 60), new BlockPos(22, FLOOR + 1, 60), Block.AIR);
    var room = new Vec3(22.5, FLOOR, 60.5);
    first.post = new Vec3(19.5, FLOOR, 60.5);
    first.feet = new Vec3(10.5, FLOOR, 60.5);
    for (; tick < 300; tick += 5) {
      lead(first, room);
      assertThat(digs(first)).as("at %d", tick).isFalse();
    }
  }
}
