package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Side;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;

/** Bots that go along with a player who is where they cannot walk to. */
@Tag("simulation")
final class SquadmateOutOfReachTest {
  private static final UUID PLAYER = new UUID(0, 99);
  private static final int GROUND = Town.GROUND;

  /** Blocks each, of the 30 or more between the player and what the orders have them watch. */
  private static final double WITH_THEM = 12;

  private static final double BESIDE = 6;

  /** How long they have to get to where they wait. */
  private static final int SETTLED = 600;

  private static final int WAITING = 2000;

  /** From the player, along the ground. They cannot get nearer than some 5 to one on a roof. */
  private static final double NEAR = 10;

  /** What each may walk while it waits. */
  private static final double FIDGETS = 20;

  private static BlockPos at(int x, int y, int z) {
    return new BlockPos(x, y, z);
  }

  /** Where the player is, and the bots along the same line. */
  enum Perch {
    PILLAR(0.5, 6, -10.5) {
      @Override
      void build(Landscape land) {
        land.fill(at(0, GROUND, 26), at(0, GROUND + 5, 26), Stuff.RUBBLE);
      }
    },
    ROOF(0.5, 6, -10.5) {
      @Override
      void build(Landscape land) {
        land.fill(at(-4, GROUND, 22), at(4, GROUND + 5, 30), Stuff.RUBBLE);
        land.fill(at(-3, GROUND, 23), at(3, GROUND + 4, 29), Stuff.AIR);
      }
    },
    /** The player is on the far side of a wall right across the field. */
    WALL(-18.5, 0, -0.5) {
      @Override
      void build(Landscape land) {
        var low = land.bounds().origin();
        land.fill(
            at(-15, GROUND, low.z()),
            at(-14, GROUND + 7, low.z() + land.bounds().sizeZ() - 1),
            Stuff.RUBBLE);
      }
    };

    private final double player;
    private final int up;
    private final double bots;

    Perch(double player, int up, double bots) {
      this.player = player;
      this.up = up;
      this.bots = bots;
    }

    abstract void build(Landscape land);

    private Spot player() {
      return new Spot(player, GROUND + up, 26.5);
    }

    private Squad squad(int size) {
      var spots = new ArrayList<Spot>();
      for (var bot = 0; bot < size; bot++)
        spots.add(new Spot(bots + Math.signum(bots - player) * 1.3 * bot, GROUND, 26.5));
      return new Squad(spots, player(), this::build);
    }
  }

  /** Bots that go along with a player, on ground with something built on it. */
  private static final class Squad implements AutoCloseable {
    private final WarLab.Ground ground;
    private final Landscape land;
    private final SimBattle battle;
    private final List<UUID> bots = new ArrayList<>();
    private final long before;

    /** Where the map shows a hamlet and there is nothing but what {@code build} puts there. */
    private Squad(List<Spot> spots, Spot player, Consumer<Landscape> build) {
      this(
          WarLab.Ground.of(Town.hamlet(), LabMain.SHIPPED),
          spots,
          player,
          land -> {
            var size = land.bounds();
            var low = size.origin();
            land.fill(
                at(low.x(), GROUND, low.z()),
                low.offset(size.sizeX() - 1, size.sizeY() - 1, size.sizeZ() - 1),
                Stuff.AIR);
            build.accept(land);
          });
    }

    private Squad(WarLab.Ground ground, List<Spot> spots, Spot player, Consumer<Landscape> change) {
      this.ground = ground;
      land = ground.town().land().copy();
      change.accept(land);
      battle = new SimBattle(ground.brains(), ground.survey(), land.blocks(), 1);
      for (var spot : spots) {
        var id = battle.enlist(new BattleBots.Recruit(Side.ATTACKERS.key(), false, 0.5)).id();
        bots.add(id);
        battle.spawn(id, spot);
      }
      battle.join(PLAYER, Side.ATTACKERS.key());
      battle.spawn(PLAYER, player);
      var cell = new Cell(2, 1);
      var watch = posts(cell);
      battle.orders(
          Side.ATTACKERS.key(),
          List.of(
              new Order(
                  new Order.Ground(cell, watch),
                  Order.Troops.behind(PLAYER, List.copyOf(bots)),
                  false,
                  Optional.empty())));
      before = land.blocks().publish().revision();
    }

    private Squad(Spot bot, Spot player, Consumer<Landscape> build) {
      this(List.of(bot), player, build);
    }

    private Map<UUID, Vec3> places() {
      var places = new LinkedHashMap<UUID, Vec3>();
      for (var seen : battle.sightings()) places.put(seen.id(), seen.stance().pos());
      return places;
    }

    private void pass(int ticks) {
      for (var tick = 0; tick < ticks; tick++) battle.tick();
    }

    /** Passes five ticks, and adds how far each bot got from where it {@code was}. */
    private Map<UUID, Vec3> walk(Map<UUID, Vec3> was, Map<UUID, Double> walked) {
      pass(5);
      var now = places();
      for (var bot : bots) walked.merge(bot, now.get(bot).distance(was.get(bot)), Double::sum);
      return now;
    }

    /** How far the furthest of them is from the player after {@code ticks} more. */
    private double apart(int ticks) {
      pass(ticks);
      var places = places();
      var player = places.get(PLAYER);
      return bots.stream()
          .map(places::get)
          .mapToDouble(feet -> feet.horizontalDistance(player))
          .max()
          .orElseThrow();
    }

    private Spot posts(Cell cell) {
      return ground.survey().posts().getOrDefault(cell, List.of()).getFirst();
    }

    private long worked() {
      return land.blocks().publish().revision() - before;
    }

    @Override
    public void close() {
      battle.close();
    }
  }

  @ParameterizedTest
  @CsvSource({
    "PILLAR, 1", "PILLAR, 2", "PILLAR, 3", "PILLAR, 5",
    "ROOF, 1", "ROOF, 2", "ROOF, 3", "ROOF, 5",
    "WALL, 1", "WALL, 2", "WALL, 3", "WALL, 5"
  })
  void theyWaitAsNearAsTheyCanGetAndStandStill(Perch perch, int size) {
    try (var squad = perch.squad(size)) {
      squad.pass(SETTLED);
      var was = squad.places();
      var walked = new LinkedHashMap<UUID, Double>();
      for (var waited = 0; waited < WAITING; waited += 5) {
        was = squad.walk(was, walked);
        assertThat(squad.apart(0)).as("after %d", waited).isLessThan(NEAR);
      }
      assertThat(walked.values()).allSatisfy(blocks -> assertThat(blocks).isLessThan(FIDGETS));
      assertThat(squad.worked()).isZero();
    }
  }

  @Test
  void theyStandStillWhileThePlayerHopsOnAndOffAPillar() {
    try (var squad = Perch.PILLAR.squad(3)) {
      squad.pass(SETTLED);
      var was = squad.places();
      var walked = new LinkedHashMap<UUID, Double>();
      for (var hop = 0; hop < 30; hop++) {
        var up = hop % 2 != 0;
        squad.battle.spawn(PLAYER, up ? Perch.PILLAR.player() : new Spot(3.5, GROUND, 26.5));
        for (var tick = 0; tick < 20; tick += 5) was = squad.walk(was, walked);
      }
      assertThat(walked.values()).allSatisfy(blocks -> assertThat(blocks).isLessThan(3));
      assertThat(squad.worked()).isZero();
    }
  }

  @ParameterizedTest
  @ValueSource(ints = {1, 3, 5})
  void theyGoAlongAgainOnceThePlayerIsDown(int size) {
    try (var squad = Perch.PILLAR.squad(size)) {
      squad.pass(SETTLED);
      squad.battle.spawn(PLAYER, new Spot(-16.5, GROUND, 40.5));
      assertThat(squad.apart(200)).isLessThan(NEAR);
      assertThat(squad.worked()).isZero();
    }
  }

  @ParameterizedTest
  @ValueSource(ints = {1, 5})
  void theyGoThroughOnceTheWallIsOpen(int size) {
    try (var squad = Perch.WALL.squad(size)) {
      squad.pass(SETTLED);
      squad.land.fill(at(-15, GROUND, 25), at(-14, GROUND + 3, 27), Stuff.AIR);
      // Just behind it they would be near enough to those who have yet to go through.
      squad.battle.spawn(PLAYER, new Spot(-28.5, GROUND, 26.5));
      assertThat(squad.apart(400)).isLessThan(NEAR);
      var places = squad.places();
      assertThat(squad.bots).allSatisfy(bot -> assertThat(places.get(bot).x()).isLessThan(-15));
    }
  }

  @Test
  void itWaitsOutsideForAPlayerWhoIsWalledIn() {
    try (var squad =
        new Squad(
            new Spot(-10.5, GROUND, 26.5),
            new Spot(0.5, GROUND, 26.5),
            land -> {
              land.fill(at(-5, GROUND, 21), at(5, GROUND + 7, 31), Stuff.RUBBLE);
              land.fill(at(-4, GROUND, 22), at(4, GROUND + 7, 30), Stuff.AIR);
            })) {
      assertThat(squad.apart(1200)).isLessThan(WITH_THEM);
      assertThat(squad.worked()).isZero();
    }
  }

  @Test
  void itBuildsNoBridgeToAPlayerAcrossAGap() {
    try (var squad =
        new Squad(
            new Spot(-10.5, GROUND, 26.5),
            new Spot(6.5, GROUND, 26.5),
            land -> {
              var low = land.bounds().origin();
              land.fill(
                  at(-3, low.y(), low.z()),
                  at(3, GROUND - 1, low.z() + land.bounds().sizeZ() - 1),
                  Stuff.AIR);
            })) {
      assertThat(squad.apart(1200)).isLessThan(WITH_THEM);
      assertThat(squad.worked()).isZero();
    }
  }

  /**
   * Their tactics are at a loss in a cellar that the map shows as shut, and the enemy in there is
   * replaced as soon as they fall.
   */
  @Test
  void theyLeaveAFightWhenThePlayerGoesFarOff() {
    var cellar = SiegeTest.Refuge.CELLAR;
    var spots = new ArrayList<Spot>();
    for (var z = 24; z < 27; z++) spots.add(new Spot(23.5, GROUND - 3, z + 0.5));
    var enemy = new UUID(0, 98);
    var stand = new Spot(27.5, GROUND - 3, 26.5);
    try (var squad =
        new Squad(
            SiegeTest.field(cellar::build),
            spots,
            new Spot(24.5, GROUND - 3, 26.5),
            cellar::blow)) {
      for (var bot : squad.bots) squad.battle.arm(bot, Armory.arms(Gear.IRON), 0);
      squad.battle.join(enemy, Side.DEFENDERS.key());
      squad.battle.spawn(enemy, stand);
      for (var tick = 0; tick < 1000; tick++) {
        if (tick == 300) squad.battle.spawn(PLAYER, new Spot(-10.5, GROUND, 26.5));
        if (!squad.battle.alive(enemy)) squad.battle.spawn(enemy, stand);
        squad.battle.tick();
      }
      assertThat(squad.apart(0)).isLessThan(NEAR);
    }
  }

  /**
   * Its feet are held up by a sliver, over two blocks of air, with a wall in the corner between: a
   * block put up against a bot on the edge of a ledge does that.
   */
  @ParameterizedTest
  @ValueSource(doubles = {6.5, -24.5})
  void itDropsOffALedgeThatOnlyJustHoldsIt(double player) {
    try (var squad =
        new Squad(
            new Spot(-9.288, GROUND + 2, 26.714),
            new Spot(player, GROUND, 26.5),
            land -> {
              land.fill(at(-9, GROUND, 23), at(-6, GROUND + 1, 29), Stuff.RUBBLE);
              land.fill(at(-9, GROUND + 2, 26), at(-9, GROUND + 2, 26), Stuff.RUBBLE);
            })) {
      assertThat(squad.apart(200)).isLessThan(BESIDE);
      assertThat(squad.worked()).isZero();
    }
  }

  private static void pit(Landscape land) {
    land.fill(at(-8, GROUND - 4, 25), at(-6, GROUND - 1, 27), Stuff.AIR);
  }

  @Test
  void itDigsItselfOutOfAPitToThem() {
    try (var squad =
        new Squad(
            new Spot(-6.5, GROUND - 4, 26.5),
            new Spot(0.5, GROUND, 26.5),
            SquadmateOutOfReachTest::pit)) {
      assertThat(squad.apart(1200)).isLessThan(BESIDE);
      assertThat(squad.worked()).isPositive();
    }
  }

  /**
   * It is shut in, its player has left the field, and so has the enemy of a bot on the other side.
   */
  @ParameterizedTest
  @CsvSource({
    "-1, 0",
    "-3, 0",
    "-400, 0",
    "0, 30",
    "0, 400",
    "0, -30",
    "0, -400",
    "-3, 400",
    "-400, -400"
  })
  void theyDigThemselvesOutWhileThePlayerIsOffTheField(int beyond, int up) {
    try (var squad =
        new Squad(
            new Spot(-6.5, GROUND - 4, 26.5),
            new Spot(0.5, GROUND, 26.5),
            land -> {
              pit(land);
              land.fill(at(6, GROUND - 4, 25), at(8, GROUND - 1, 27), Stuff.AIR);
            })) {
      var x = beyond == 0 ? 0 : squad.land.bounds().origin().x() + beyond;
      squad.battle.spawn(PLAYER, new Spot(x + 0.5, GROUND + up, 26.5));
      var foe = squad.battle.enlist(new BattleBots.Recruit(Side.DEFENDERS.key(), false, 0.5)).id();
      squad.battle.spawn(foe, new Spot(7.5, GROUND - 4, 26.5));
      var post = new Cell(-1, 1);
      var feet = squad.posts(post);
      squad.battle.orders(
          Side.DEFENDERS.key(),
          List.of(new Order(new Order.Ground(post, feet), 1, false, Optional.empty())));
      squad.pass(1200);
      assertThat(squad.places().get(squad.bots.getFirst()).y()).as("led").isGreaterThan(GROUND - 2);
      assertThat(squad.places().get(foe).y()).as("unled").isGreaterThan(GROUND - 2);
    }
  }

  /** Out of the pit, and no further: it does not build its way up to them. */
  @ParameterizedTest
  @EnumSource(
      value = Perch.class,
      names = {"PILLAR", "ROOF"})
  void itDigsItselfOutWhenThePlayerCannotBeReachedEither(Perch perch) {
    try (var squad =
        new Squad(
            new Spot(-6.5, GROUND - 4, 26.5),
            perch.player(),
            land -> {
              pit(land);
              perch.build(land);
            })) {
      squad.pass(800);
      var bot = squad.places().get(squad.bots.getFirst());
      assertThat(bot.y()).isBetween(GROUND - 1.5, GROUND + 1.5);
      assertThat(squad.apart(0)).isLessThan(NEAR);
      var worked = squad.worked();
      assertThat(worked).isBetween(1L, 12L);
      squad.pass(600);
      assertThat(squad.worked()).isEqualTo(worked);
    }
  }
}
