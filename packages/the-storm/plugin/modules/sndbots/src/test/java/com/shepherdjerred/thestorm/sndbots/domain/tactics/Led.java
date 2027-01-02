package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.levers;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotKind;
import com.shepherdjerred.thestorm.sndbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamPlan;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.IntStream;
import java.util.stream.Stream;

/** A squad that a human in the open leads, for tests of how it goes along with them. */
final class Led {

  static final CombatantId LEADER = new CombatantId(9);

  /** Where the leader is: in the open, with level ground all round. */
  static final Vec3 OPEN = new Vec3(14.5, 1, 14.5);

  private static final NavArtifact NAV = SyntheticMap.bake();

  /** What the bots know of the map and of themselves. */
  static final TacticsContext CONTEXT =
      new TacticsContext(
          NAV,
          levers(0.8),
          new Style(0.5, 0.5, 0.5, 0.5),
          Kit.TROOPER,
          Archetype.TACTICIAN,
          Set.of(),
          42,
          null);

  private Led() {}

  static List<CombatantView> squad(Vec3... at) {
    return IntStream.range(0, at.length).mapToObj(n -> combatant(n, RED, at[n])).toList();
  }

  static Slot slot(CombatantView bot) {
    return new Slot(
        Slot.ownKey(bot.id(), Slot.supportKey(LEADER, 0)),
        SlotKind.ESCORT,
        Role.ESCORT,
        OPEN,
        new Vec3(30.5, 1, 14.5),
        -1,
        -1,
        Optional.empty(),
        0);
  }

  /** What each of {@code squad} makes of a leader who looks along {@code yaw}, and of enemies. */
  static List<Situation> situations(
      List<CombatantView> squad, double yaw, CombatantView... enemies) {
    var leader = combatant(LEADER.value(), RED, OPEN).withFacing(new Facing(yaw, 0));
    var assigned = new HashMap<CombatantId, String>();
    squad.forEach(bot -> assigned.put(bot.id(), slot(bot).key()));
    var seen = List.of(enemies);
    var plan =
        new TeamPlan(
            Optional.of(Strategy.SPLIT),
            Optional.of(OPEN),
            Optional.empty(),
            List.of(),
            0.5,
            squad.stream().map(Led::slot).toList(),
            assigned,
            1,
            Map.of(),
            -1,
            Optional.empty(),
            Set.of());
    var snapshot =
        new WorldSnapshot(
            1,
            MatchPhase.LIVE,
            Stream.of(List.of(leader), squad, seen).flatMap(List::stream).toList(),
            List.of(),
            PoisonView.NONE,
            NAV.mapId(),
            List.of(),
            List.of(),
            List.of(),
            List.of(),
            List.of());
    return squad.stream()
        .map(bot ->
            new Situation(
                bot,
                snapshot,
                new Percept(PerceptionState.EMPTY, seen, 1),
                Blackboard.open(RED, Strategy.SPLIT).withPlan(plan, 1),
                Role.ESCORT))
        .toList();
  }
}
