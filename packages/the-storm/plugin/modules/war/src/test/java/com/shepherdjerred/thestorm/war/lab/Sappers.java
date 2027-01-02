package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.app.battle.Danger;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import com.shepherdjerred.thestorm.war.domain.Charge;
import com.shepherdjerred.thestorm.war.domain.Toll;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.DoubleStream;

/** The sappers alive in a lab battle and their charges. */
final class Sappers {

  private final WarConfig.Satchel rules;
  private final Map<UUID, Charge> charges = new LinkedHashMap<>();

  Sappers(WarConfig.Satchel rules) {
    this.rules = rules;
  }

  double power() {
    return rules.power();
  }

  /** Gives {@code id} a charge for the life it begins. */
  void equip(UUID id) {
    charges.put(id, new Charge(rules.fuseSeconds()));
  }

  void fallen(UUID id) {
    charges.remove(id);
  }

  /** Has them all see to their charges for {@code seconds}; returns those whose charge blows. */
  List<Sighting> work(List<Sighting> everybody, double seconds) {
    var players = everybody.stream().filter(seen -> seen.id().equals(Guest.ID)).toList();
    return everybody.stream()
        .filter(seen -> seen.alive() && charges.containsKey(seen.id()))
        .filter(seen -> {
          var charge = Optional.ofNullable(charges.get(seen.id())).orElseThrow();
          return charge.step(
                  () -> distances(everybody, seen, false).anyMatch(away -> away <= Charge.BESIDE),
                  () ->
                      Toll.of(
                              Toll.reach(rules.power()),
                              distances(everybody, seen, true),
                              distances(everybody, seen, false))
                          .among(Toll.reach(rules.power()), distances(players, seen, true)),
                  seconds)
              == Charge.Change.BLOWN;
        })
        .toList();
  }

  /** How far from {@code sapper} its living friends are, or its living enemies. */
  private static DoubleStream distances(
      List<Sighting> everybody, Sighting sapper, boolean friends) {
    return everybody.stream()
        .filter(other -> other.alive() && !other.id().equals(sapper.id()))
        .filter(other -> other.side().equals(sapper.side()) == friends)
        .mapToDouble(other -> other.stance().pos().distance(sapper.stance().pos()));
  }

  /** The lit charges, for everybody else to run from. */
  List<Danger> dangers(List<Sighting> everybody) {
    return everybody.stream()
        .filter(seen -> seen.alive())
        .filter(
            seen -> Optional.ofNullable(charges.get(seen.id())).filter(Charge::burning).isPresent())
        .map(seen ->
            new Danger(
                spot(seen.stance().pos()), Toll.reach(rules.power()), Optional.of(seen.id())))
        .toList();
  }

  private static Spot spot(Vec3 at) {
    return new Spot(at.x(), at.y(), at.z());
  }
}
