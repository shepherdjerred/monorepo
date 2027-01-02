package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.war.domain.Headcount;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.War;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/** Logs how a war stands, for whoever is tuning it. */
final class WarLog {

  private final ComponentLogger logger;
  private final War war;
  private final BattleBots.Battle battle;
  private final Arsenal arsenal;
  private final Map<Side, String> lines = new EnumMap<>(Side.class);
  private int captures;
  private int retakes;

  WarLog(ComponentLogger logger, War war, BattleBots.Battle battle, Arsenal arsenal) {
    this.logger = logger;
    this.war = war;
    this.battle = battle;
    this.arsenal = arsenal;
  }

  /** A chunk went to {@code side}. */
  void taken(Side side) {
    if (side == Side.ATTACKERS) captures++;
    else retakes++;
  }

  /** A side's orders as text: each chunk, who was sent, who is there and how far it is taken. */
  void orders(Side side, List<Order> orders, Map<Tile, Headcount> standing) {
    var line =
        orders.stream()
            .map(order -> {
              var tile = Battlefield.tile(order.cell());
              var count = standing.getOrDefault(tile, Headcount.NOBODY);
              return (order.assault() ? "take " : "hold ")
                  + "%d,%d:%d sent, %d v %d, %d%%"
                      .formatted(
                          tile.x(),
                          tile.z(),
                          order.bots(),
                          count.of(side),
                          count.of(side.other()),
                          Math.round(war.conquest().progress(tile) * 100));
            })
            .collect(Collectors.joining("; "));
    lines.put(side, line);
  }

  void write() {
    var vitals = battle.vitals();
    logger.info(
        "war: {}s left; attackers hold {}/{} ({} taken, {} retaken); automatons {} v {};"
            + " frozen {}, rescued {}; bots p95 {} ms, governor {}",
        Math.round(war.secondsLeft()),
        war.conquest().held(Side.ATTACKERS),
        war.conquest().needed(),
        captures,
        retakes,
        war.army(Side.ATTACKERS).left(),
        war.army(Side.DEFENDERS).left(),
        vitals.frozen(),
        vitals.rescued(),
        Math.round(vitals.sectionP95Millis() * 100) / 100.0,
        vitals.governorLevel());
    logger.info(
        "war: {} blasts; engineers laid {}, {} holes left, {} turrets; golems {} v {}, wolves {} v {}, turrets {} v {}",
        arsenal.blasts().count(),
        arsenal.engineers().laid(),
        arsenal.engineers().holes(),
        arsenal.engineers().built(),
        arsenal.beasts().count(Side.ATTACKERS, BattleBots.Beast.GOLEM),
        arsenal.beasts().count(Side.DEFENDERS, BattleBots.Beast.GOLEM),
        arsenal.beasts().count(Side.ATTACKERS, BattleBots.Beast.WOLF),
        arsenal.beasts().count(Side.DEFENDERS, BattleBots.Beast.WOLF),
        arsenal.turrets().count(Side.ATTACKERS),
        arsenal.turrets().count(Side.DEFENDERS));
    lines.forEach((side, line) -> logger.info("war: {}: {}", side.key(), line));
  }
}
