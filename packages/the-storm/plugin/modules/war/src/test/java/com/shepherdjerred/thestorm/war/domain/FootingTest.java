package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * Battles of chance on ground with cliffs and deep water in and around it, where automatons and
 * players turn up anywhere: whatever happens, nobody is told to be where nobody can stand.
 */
final class FootingTest {

  private static final WarConfig.Squads RULES = new WarConfig.Squads(5, 6, 0.75, 0.5);
  private static final double STEP = 0.25;
  private static final int SIDE = 6;
  private static final UUID PLAYER = new UUID(1, 0);

  /** One battle; its armies are as big as they are given, and only the rules move it on. */
  private static final class Skirmish {
    private final SplittableRandom random;
    private final Set<Tile> nowhere = new HashSet<>();
    private final War war;
    private final Map<Side, Commander> commanders = new LinkedHashMap<>();
    private final Map<Side, Map<UUID, Tile>> bots = new LinkedHashMap<>();
    private final Map<Side, Map<UUID, Tile>> players = new LinkedHashMap<>();
    private final Set<Job> jobs = EnumSet.noneOf(Job.class);
    private int led;

    private Skirmish(long seed, int attackers, int defenders) {
      random = new SplittableRandom(seed);
      var tiles = new ArrayList<Tile>();
      for (var x = -3; x < SIDE + 3; x++) {
        for (var z = -2; z < SIDE + 2; z++) {
          var tile = new Tile(x, z);
          if (!tile.equals(base(Side.ATTACKERS))
              && !tile.equals(base(Side.DEFENDERS))
              && random.nextInt(4) == 0) nowhere.add(tile);
          else if (x >= 0 && x < SIDE && z >= 0 && z < SIDE) tiles.add(tile);
        }
      }
      var edge = tiles.stream().filter(tile -> tile.x() == tiles.getFirst().x()).toList();
      war =
          new War(
              new Conquest(tiles, edge, 2, 0.5),
              new Army(attackers, 10),
              new Army(defenders, 10),
              600);
      for (var side : Side.values()) {
        var commander = new Commander(side, this::walk, RULES);
        for (var n = 0; n < 10; n++) commander.enlist(bot(side, n), n % 4 == 3);
        commanders.put(side, commander);
        bots.put(side, new LinkedHashMap<>());
        players.put(side, new LinkedHashMap<>());
      }
    }

    private static Tile base(Side side) {
      return new Tile(side == Side.ATTACKERS ? -2 : SIDE + 1, 2);
    }

    private static UUID bot(Side side, int number) {
      return new UUID(side == Side.ATTACKERS ? 2 : 3, number);
    }

    private double walk(Tile from, Tile to) {
      return nowhere.contains(from) || nowhere.contains(to)
          ? Double.POSITIVE_INFINITY
          : Plain.FLAT.walk(from, to);
    }

    /** Fights on for a while, and looks at every order on the way. */
    private void fight() {
      for (var step = 0; step < 800 && war.ending().isEmpty(); step++) {
        var standing = standing();
        war.advance(standing, STEP);
        for (var side : Side.values()) {
          send(side);
          if (war.army(side).live() > 0) order(side, standing);
        }
      }
    }

    private Map<Tile, Headcount> standing() {
      var standing = new HashMap<Tile, Headcount>();
      bots.forEach((side, living) ->
          living
              .values()
              .forEach(
                  at -> standing.put(at, standing.getOrDefault(at, Headcount.NOBODY).plus(side))));
      return standing;
    }

    /** Some fall, others come, and now and then a player joins, leaves or is somewhere else. */
    private void send(Side side) {
      var living = at(bots, side);
      for (var n = 0; n < 10; n++) {
        var bot = bot(side, n);
        if (living.containsKey(bot) && random.nextInt(60) == 0) {
          living.remove(bot);
          war.army(side).lose();
        } else if (!living.containsKey(bot) && war.army(side).canSend()) {
          war.army(side).send();
          living.put(bot, base(side));
        }
      }
      if (random.nextInt(40) == 0) at(players, side).clear();
      else if (random.nextInt(20) == 0) at(players, side).put(PLAYER, anywhere());
    }

    private static Map<UUID, Tile> at(Map<Side, Map<UUID, Tile>> all, Side side) {
      return all.computeIfAbsent(side, _ -> new LinkedHashMap<>());
    }

    private Tile anywhere() {
      return new Tile(random.nextInt(-3, SIDE + 3), random.nextInt(-2, SIDE + 2));
    }

    private void order(Side side, Map<Tile, Headcount> standing) {
      var living = at(bots, side);
      var commander = commanders.computeIfAbsent(side, _ -> new Commander(side, this::walk, RULES));
      var plan = commander.plan(new Scene(war, standing, living, at(players, side)), STEP);
      for (var task : plan.tasks()) {
        jobs.add(task.job());
        if (task.order().leader().isPresent()) led++;
        assertThat(nowhere).as("%s", task).doesNotContain(task.tile(), task.order().tile());
        for (var bot : task.bots()) living.computeIfPresent(bot, (_, at) -> towards(at, task));
      }
      for (var post : plan.posts()) assertThat(nowhere).doesNotContain(post.tile());
      for (var bot : living.keySet()) {
        commander.rally(bot).ifPresent(at -> assertThat(nowhere).doesNotContain(at));
      }
    }

    /** Most do as they are told after a while; some go astray, into the water too. */
    private Tile towards(Tile at, Task task) {
      if (random.nextInt(12) != 0) return at;
      if (random.nextInt(4) != 0) return task.tile();
      var near = at.neighbours();
      return near.get(random.nextInt(near.size()));
    }
  }

  @Test
  void nobodyIsEverToldToBeWhereNobodyCanStand() {
    var jobs = EnumSet.noneOf(Job.class);
    var led = 0;
    for (var seed = 1; seed <= 300; seed++) {
      var skirmish = new Skirmish(seed, 50, 50);
      skirmish.fight();
      jobs.addAll(skirmish.jobs);
      led += skirmish.led;
    }
    assertThat(jobs).containsExactlyInAnyOrder(Job.values());
    assertThat(led).isPositive();
  }

  /** As in a real battle that broke down: 26 against 3, with a player leading some of the 26. */
  @Test
  void norWhenTheBattleIsAllButWon() {
    for (var seed = 1; seed <= 300; seed++) {
      var skirmish = new Skirmish(seed, 26, 3);
      var taken = List.copyOf(skirmish.war.conquest().tiles()).subList(0, 7);
      for (var n = 0; n < 40; n++) {
        var standing = new HashMap<Tile, Headcount>();
        for (var tile : taken) standing.put(tile, new Headcount(1, 0));
        skirmish.war.advance(standing, STEP);
      }
      Skirmish.at(skirmish.players, Side.ATTACKERS).put(PLAYER, skirmish.anywhere());
      skirmish.fight();
    }
  }
}
