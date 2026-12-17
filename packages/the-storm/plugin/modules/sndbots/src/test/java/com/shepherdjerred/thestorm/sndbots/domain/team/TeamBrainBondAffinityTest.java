package com.shepherdjerred.thestorm.sndbots.domain.team;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.BLUE;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.TrainingYardNav;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombId;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombOwner;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombState;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombView;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

/** Bonded bots prefer their human's support slot when equidistant from unbonded teammates. */
final class TeamBrainBondAffinityTest {

  private static final NavArtifact NAV = TrainingYardNav.NAV;
  private static final BombId RED_BOMB = new BombId(0);
  private static final BombId BLUE_BOMB = new BombId(1);
  private static final BombId NUKE = new BombId(2);
  private static final CombatantId HUMAN = new CombatantId(50);
  private static final CombatantId OTHER_HUMAN = new CombatantId(51);

  private static Vec3 bomb(String name) {
    return NAV.sites().bomb(name).orElseThrow().cell().center();
  }

  private static Vec3 ground(Vec3 at) {
    return NAV.graph().feet(NAV.graph().nearestNodeWithin(at, 6).orElseThrow());
  }

  private static List<BombView> bombs(BombState blue) {
    var out = new ArrayList<BombView>();
    for (var site : NAV.sites().bombs()) {
      var id =
          switch (site.name()) {
            case "red-1" -> RED_BOMB;
            case "blue-1" -> BLUE_BOMB;
            default -> NUKE;
          };
      var owner =
          site.team()
              .<BombOwner>map(team -> new BombOwner.Team(new TeamId(team)))
              .orElseGet(BombOwner.Nuke::new);
      out.add(
          new BombView(
              id, owner, site.cell().center(), id.equals(BLUE_BOMB) ? blue : new BombState.Idle()));
    }
    return out;
  }

  private static List<CombatantView> reds(int size) {
    var spawns =
        NAV.sites().spawns().stream()
            .filter(site -> site.team().orElseThrow().equals("red"))
            .sorted((a, b) -> a.name().compareTo(b.name()))
            .toList();
    var out = new ArrayList<CombatantView>();
    for (var i = 0; i < size; i++) {
      out.add(Fixtures.combatant(i + 1, RED, spawns.get(i).cell().feet()));
    }
    return out;
  }

  private static WorldSnapshot snapshot(
      List<CombatantView> bots, List<CombatantView> humans, BombState blue) {
    var everyone = new ArrayList<CombatantView>(bots);
    everyone.addAll(humans);
    for (var i = 0; i < bots.size() + humans.size(); i++) {
      everyone.add(Fixtures.combatant(99 + i, BLUE, NAV.sites().spawns().getLast().cell().feet()));
    }
    return new WorldSnapshot(
        0,
        MatchPhase.LIVE,
        everyone,
        bombs(blue),
        PoisonView.NONE,
        NAV.mapId(),
        List.of(),
        List.of(),
        List.of(),
        List.of(),
        List.of());
  }

  private static Map<CombatantId, SlotFit.Member> members(List<CombatantView> bots) {
    var out = new HashMap<CombatantId, SlotFit.Member>();
    for (var bot : bots) {
      out.put(
          bot.id(),
          new SlotFit.Member(
              Archetype.TACTICIAN,
              Set.of(),
              Map.of(Role.PLANT, 1.0, Role.ESCORT, 0.8),
              Kit.TROOPER));
    }
    return out;
  }

  private static List<CombatantId> holders(TeamPlan plan, CombatantId human) {
    var keys =
        plan.slots().stream()
            .filter(slot -> slot.buddy().filter(human::equals).isPresent())
            .map(Slot::key)
            .toList();
    return plan.assignment().entrySet().stream()
        .filter(entry -> keys.contains(entry.getValue()))
        .map(Map.Entry::getKey)
        .sorted()
        .toList();
  }

  @Test
  void bondedBotGetsEquidistantHumanCompanySupportSlot() {
    var bots = new ArrayList<>(reds(6));
    var forward = ground(bomb("blue-1").plus(-12, 0, 0));
    bots.set(4, bots.get(4).withPos(forward));
    bots.set(5, bots.get(5).withPos(forward));
    var human = Fixtures.combatant(HUMAN.value(), RED, ground(bomb("blue-1").plus(-8, 0, 0)));
    var world = snapshot(bots, List.of(human), new BombState.Idle());
    var members = members(bots);
    var botA = bots.get(4).id();
    var botB = bots.get(5).id();

    var planForA =
        TeamBrain.tick(
                Blackboard.open(RED, Strategy.RUSH),
                new TeamBrain.TeamSituation(
                    NAV, world, bots, members, Map.of(botA, Map.of(HUMAN, 0.30)), true),
                new SplittableRandom(1))
            .plan();
    assertThat(holders(planForA, HUMAN)).containsExactly(botA);

    var planForB =
        TeamBrain.tick(
                Blackboard.open(RED, Strategy.RUSH),
                new TeamBrain.TeamSituation(
                    NAV, world, bots, members, Map.of(botB, Map.of(HUMAN, 0.30)), true),
                new SplittableRandom(1))
            .plan();
    assertThat(holders(planForB, HUMAN)).containsExactly(botB);

    var planStrongerB =
        TeamBrain.tick(
                Blackboard.open(RED, Strategy.RUSH),
                new TeamBrain.TeamSituation(
                    NAV,
                    world,
                    bots,
                    members,
                    Map.of(botA, Map.of(HUMAN, 0.30), botB, Map.of(HUMAN, 0.90)),
                    true),
                new SplittableRandom(1))
            .plan();
    assertThat(holders(planStrongerB, HUMAN)).containsExactly(botB);
  }

  @Test
  void bondedBotsWinEquidistantUrgentCoverSlots() {
    var bots = new ArrayList<>(reds(6));
    var forward = ground(bomb("blue-1").plus(-12, 0, 0));
    bots.set(3, bots.get(3).withPos(forward));
    bots.set(4, bots.get(4).withPos(forward));
    bots.set(5, bots.get(5).withPos(forward));
    var human = Fixtures.combatant(HUMAN.value(), RED, ground(bomb("blue-1").plus(-2, 0, 0)));
    var world = snapshot(bots, List.of(human), new BombState.Arming(RED, 0.2, 1));
    var botFour = bots.get(3).id();
    var botSix = bots.get(5).id();

    var plan =
        TeamBrain.tick(
                Blackboard.open(RED, Strategy.RUSH),
                new TeamBrain.TeamSituation(
                    NAV,
                    world,
                    bots,
                    members(bots),
                    Map.of(botFour, Map.of(HUMAN, 0.50), botSix, Map.of(HUMAN, 0.75)),
                    true),
                new SplittableRandom(1))
            .plan();

    assertThat(holders(plan, HUMAN)).containsExactly(botFour, botSix);
  }

  @Test
  void emptyAffinitiesLeavesAssignmentUnchanged() {
    var bots = new ArrayList<>(reds(6));
    var forward = ground(bomb("blue-1").plus(-12, 0, 0));
    bots.set(4, bots.get(4).withPos(forward));
    bots.set(5, bots.get(5).withPos(forward));
    var human = Fixtures.combatant(HUMAN.value(), RED, ground(bomb("blue-1").plus(-8, 0, 0)));
    var world = snapshot(bots, List.of(human), new BombState.Idle());
    var members = members(bots);

    var legacy =
        TeamBrain.tick(
            Blackboard.open(RED, Strategy.RUSH),
            new TeamBrain.TeamSituation(NAV, world, bots, members),
            new SplittableRandom(7));
    var empty =
        TeamBrain.tick(
            Blackboard.open(RED, Strategy.RUSH),
            new TeamBrain.TeamSituation(NAV, world, bots, members, Map.of(), true),
            new SplittableRandom(7));

    assertThat(empty).isEqualTo(legacy);
  }

  @Test
  void profitAddsBuddyAffinityOnlyForMatchingHumanSupportSlot() {
    var bots = reds(2);
    var bot = bots.getFirst();
    var human = Fixtures.combatant(HUMAN.value(), RED, ground(bomb("blue-1").plus(-8, 0, 0)));
    var world = snapshot(bots, List.of(human), new BombState.Idle());
    var members = members(bots);

    var baseline =
        new TeamBrain.Dealing(
            TeamPlan.NONE,
            new TeamBrain.TeamSituation(NAV, world, bots, members),
            bots,
            false,
            Set.of(),
            List.of());
    var bonded =
        new TeamBrain.Dealing(
            TeamPlan.NONE,
            new TeamBrain.TeamSituation(
                NAV, world, bots, members, Map.of(bot.id(), Map.of(HUMAN, 0.60)), true),
            bots,
            false,
            Set.of(),
            List.of());

    var matchingSupport =
        new Slot(
            Slot.supportKey(HUMAN, 0),
            SlotKind.ESCORT,
            Role.ESCORT,
            human.pos(),
            human.pos(),
            -1,
            -1,
            Optional.empty(),
            HumanSupport.COMPANY_SIDE);
    var otherSupport =
        new Slot(
            Slot.supportKey(OTHER_HUMAN, 0),
            SlotKind.ESCORT,
            Role.ESCORT,
            human.pos(),
            human.pos(),
            -1,
            -1,
            Optional.empty(),
            HumanSupport.COMPANY_SIDE);
    var laneSlot =
        new Slot(
            "lane-0",
            SlotKind.LANE,
            Role.ROTATE,
            human.pos(),
            human.pos(),
            0,
            -1,
            Optional.empty(),
            0);

    assertThat(
            TeamBrain.profit(bonded, bot, matchingSupport, 10)
                - TeamBrain.profit(baseline, bot, matchingSupport, 10))
        .isCloseTo(0.60, within(1e-9));
    assertThat(
            TeamBrain.profit(bonded, bot, otherSupport, 10)
                - TeamBrain.profit(baseline, bot, otherSupport, 10))
        .isCloseTo(0.0, within(1e-9));
    assertThat(
            TeamBrain.profit(bonded, bot, laneSlot, 10)
                - TeamBrain.profit(baseline, bot, laneSlot, 10))
        .isCloseTo(0.0, within(1e-9));
  }

  @Test
  void teamSituationDefensivelyCopiesAndRejectsInvalidAffinities() {
    var bots = reds(2);
    var botId = bots.getFirst().id();
    var world = snapshot(bots, List.of(), new BombState.Idle());
    var members = members(bots);

    var inner = new HashMap<CombatantId, Double>();
    inner.put(HUMAN, 0.45);
    var outer = new HashMap<CombatantId, Map<CombatantId, Double>>();
    outer.put(botId, inner);

    var situation = new TeamBrain.TeamSituation(NAV, world, bots, members, outer, true);
    inner.put(HUMAN, 0.99);
    outer.clear();

    assertThat(situation.buddyAffinity(botId, HUMAN)).isEqualTo(0.45);
    assertThat(situation.buddyAffinity(botId, OTHER_HUMAN)).isZero();

    assertThatThrownBy(() ->
            new TeamBrain.TeamSituation(
                NAV, world, bots, members, Map.of(botId, Map.of(HUMAN, -0.1)), true))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            new TeamBrain.TeamSituation(
                NAV, world, bots, members, Map.of(botId, Map.of(HUMAN, Double.NaN)), true))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            new TeamBrain.TeamSituation(
                NAV,
                world,
                bots,
                members,
                Map.of(botId, Map.of(HUMAN, Double.POSITIVE_INFINITY)),
                true))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
