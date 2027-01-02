package com.shepherdjerred.thestorm.war.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.War;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.BiFunction;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/** Both armies' automatons: who is alive, what each one's trade is and when the next comes. */
final class Soldiers {

  private static final double BODY_REST_SECONDS = 3;

  /** An automaton body, used again for the next of the pool when its last one falls. */
  private static final class Body {
    private final BattleBots.Soldier soldier;
    private final Side side;
    private double rest;
    private boolean fighting;
    private boolean sapper;
    private boolean engineer;

    private Body(BattleBots.Soldier soldier, Side side) {
      this.soldier = soldier;
      this.side = side;
    }
  }

  private final Setup setup;
  private final BattleBots.Battle battle;
  private final Map<UUID, Body> bodies = new LinkedHashMap<>();

  Soldiers(Setup setup, BattleBots.Battle battle) {
    this.setup = setup;
    this.battle = battle;
  }

  /** Makes body {@code number} of {@code side}'s. */
  BattleBots.Soldier enlist(Side side, int number) {
    var rules = setup.automatons();
    var archer = rules.archer(number);
    var soldier = battle.enlist(new BattleBots.Recruit(side.key(), archer, rules.skill()));
    bodies.put(soldier.id(), new Body(soldier, side));
    return soldier;
  }

  boolean has(UUID fighter) {
    return bodies.containsKey(fighter);
  }

  String name(UUID fighter) {
    return Optional.ofNullable(bodies.get(fighter)).orElseThrow().soldier.name();
  }

  Optional<Side> side(UUID fighter) {
    return Optional.ofNullable(bodies.get(fighter)).map(body -> body.side);
  }

  /** The bodies of {@code side} that are alive and fighting. */
  List<Player> of(Side side) {
    return bodies.values().stream()
        .filter(body -> body.fighting && body.side == side)
        .flatMap(body -> entity(body).stream())
        .toList();
  }

  /** Where the living of {@code side} are. */
  Map<UUID, Tile> tiles(Side side) {
    var tiles = new LinkedHashMap<UUID, Tile>();
    for (var body : of(side)) {
      var at = requireNonNull(body.getLocation());
      tiles.put(body.getUniqueId(), Tile.at(at.getBlockX(), at.getBlockZ()));
    }
    return tiles;
  }

  private Optional<Player> entity(Body body) {
    return setup.context().plugin().getServer().getEntity(body.soldier.id()) instanceof Player found
            && !found.isDead()
        ? Optional.of(found)
        : Optional.empty();
  }

  /** Counts the fallen out of their armies, and their bodies' rest down. */
  void bury(War war, Arsenal arsenal, double seconds) {
    for (var body : bodies.values()) {
      if (body.fighting && !battle.alive(body.soldier.id())) {
        body.fighting = false;
        body.rest = BODY_REST_SECONDS;
        arsenal.blasts().defuse(body.soldier.id());
        war.army(body.side).lose();
      }
      body.rest = Math.max(0, body.rest - seconds);
    }
  }

  /** Sends in the next of each pool whose body is free, where {@code muster} says that one goes. */
  void reinforce(War war, BiFunction<Side, UUID, Location> muster) {
    for (var body : bodies.values()) {
      var army = war.army(body.side);
      if (body.fighting || body.rest > 0 || !army.canSend()) continue;
      var at = muster.apply(body.side, body.soldier.id());
      var number = army.send();
      battle.spawn(body.soldier.id(), new Spot(at.getX(), at.getY(), at.getZ()));
      var entity = setup.context().plugin().getServer().getEntity(body.soldier.id());
      if (!(entity instanceof Player player)) {
        throw new IllegalStateException(body.soldier.name() + " has no body after spawning");
      }
      equip(body, player, number);
      body.fighting = true;
    }
  }

  /** Arms {@code body}, number {@code number} of its army, and gives it its trade. */
  private void equip(Body body, Player player, int number) {
    setup.kits().arm(player, body.soldier.hands(), body.side, setup.forces().gear().of(number));
    var archer = body.soldier.hands().bow().isPresent();
    body.sapper = setup.automatons().sapper(number, archer);
    if (body.sapper) WarKits.sapper(player);
    body.engineer = setup.automatons().engineer(number, archer);
    if (body.engineer) WarKits.engineer(player);
  }

  /** Has every sapper and engineer work at its trade for {@code seconds}. */
  void work(War war, Arsenal arsenal, double seconds) {
    for (var body : bodies.values()) {
      if (!body.fighting) continue;
      entity(body)
          .ifPresent(worker -> {
            if (body.sapper) arsenal.blasts().sap(worker, body.side, seconds);
            if (body.engineer) {
              arsenal.engineers().step(worker, body.side, front(war, body, worker), seconds);
            }
          });
    }
  }

  /** Whether {@code body} stands on ground the enemy could take next; a drill has no enemy. */
  private boolean front(War war, Body body, Player worker) {
    if (setup.forces().drill()) return false;
    var at = requireNonNull(worker.getLocation());
    return war.conquest().open(body.side.other(), Tile.at(at.getBlockX(), at.getBlockZ()));
  }
}
