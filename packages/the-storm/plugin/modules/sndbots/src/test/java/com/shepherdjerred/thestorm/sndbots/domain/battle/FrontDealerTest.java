package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.MapBaker;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotFit;
import com.shepherdjerred.thestorm.sndbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamBrain;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class FrontDealerTest {

  private static final NavArtifact NAV =
      MapBaker.bake("front", new SyntheticMap(true), SyntheticMap.sites());
  private static final Cell HERE = new Cell(0, 0);
  private static final Cell THERE = new Cell(1, 0);
  private static final Map<Cell, List<Vec3>> POSTS =
      Map.of(
          HERE, List.of(new Vec3(1, 1, 1), new Vec3(5, 1, 5), new Vec3(9, 1, 9)),
          THERE, List.of(new Vec3(17, 1, 1), new Vec3(21, 1, 5), new Vec3(25, 1, 9)));

  private static final SlotFit.Member MEMBER =
      new SlotFit.Member(Archetype.TACTICIAN, Set.of(), Map.of(), Kit.TROOPER);

  private final FrontDealer dealer =
      new FrontDealer(POSTS, id -> new CombatantId((int) id.getLeastSignificantBits()));

  private static UUID bot(int number) {
    return new UUID(0, number);
  }

  private static Order.Ground ground(Cell cell) {
    return new Order.Ground(cell, new Spot(0, 1, 0));
  }

  private static Order named(Cell cell, int... bots) {
    var troops = Order.Troops.of(Arrays.stream(bots).mapToObj(FrontDealerTest::bot).toList());
    return new Order(ground(cell), troops, false, Optional.empty());
  }

  /** What is dealt while the bots numbered {@code living} are alive. */
  private List<Slot> deal(List<Order> orders, int... living) {
    dealer.orders(RED, orders);
    var bots =
        IntStream.of(living).mapToObj(n -> Fixtures.combatant(n, RED, new Vec3(3, 1, 3))).toList();
    var snapshot =
        new WorldSnapshot(
            1,
            MatchPhase.LIVE,
            bots,
            List.of(),
            PoisonView.NONE,
            NAV.mapId(),
            List.of(),
            List.of(),
            List.of(),
            List.of(),
            List.of());
    return dealer.deal(
        Blackboard.open(RED, Strategy.RUSH),
        new TeamBrain.TeamSituation(
            NAV,
            snapshot,
            bots,
            bots.stream().collect(Collectors.toUnmodifiableMap(CombatantView::id, _ -> MEMBER))),
        bots);
  }

  private static List<Integer> owners(List<Slot> slots, Cell cell) {
    return slots.stream()
        .filter(slot -> Cell.at((int) slot.pos().x(), (int) slot.pos().z()).equals(cell))
        .flatMap(slot -> slot.owner().stream())
        .map(CombatantId::value)
        .toList();
  }

  @Test
  void anOrderThatNamesItsBotsIsForThemAlone() {
    var slots = deal(List.of(named(HERE, 4, 2), named(THERE, 1, 3)), 1, 2, 3, 4);
    assertThat(owners(slots, HERE)).containsExactlyInAnyOrder(2, 4);
    assertThat(owners(slots, THERE)).containsExactlyInAnyOrder(1, 3);
  }

  @Test
  void theOthersKeepTheirPostsWhenOneFalls() {
    var orders = List.of(named(HERE, 1, 2, 3));
    var before = deal(orders, 1, 2, 3);
    var after = deal(orders, 2, 3);
    assertThat(after).hasSize(2);
    assertThat(before).containsAll(after);
  }

  @Test
  void whoeverNobodyNamedFillsTheOtherOrders() {
    var any = new Order(ground(THERE), 1, false, Optional.empty());
    var slots = deal(List.of(named(HERE, 1), any), 1, 2, 3);
    assertThat(slots).hasSize(3);
    assertThat(owners(slots, HERE)).containsExactly(1);
    assertThat(slots.stream().filter(slot -> slot.owner().isEmpty())).hasSize(2);
  }

  @Test
  void anOrderForAnybodyBelongsToNobody() {
    var slots = deal(List.of(new Order(ground(HERE), 2, true, Optional.empty())), 1, 2);
    assertThat(slots).hasSize(2).allMatch(slot -> slot.owner().isEmpty());
  }

  @Test
  void theSquadOfAPlayerGoesAlongWithThem() {
    var squad =
        new Order(
            ground(HERE),
            Order.Troops.behind(bot(9), List.of(bot(1), bot(2))),
            false,
            Optional.of(new Spot(4, 1, 4)));
    var slots = deal(List.of(squad, named(HERE, 3)), 1, 2, 3);
    assertThat(slots.stream().filter(Slot::led))
        .hasSize(2)
        .allMatch(slot -> slot.buddy().equals(Optional.of(new CombatantId(9))))
        .extracting(slot -> slot.owner().orElseThrow().value())
        .containsExactly(1, 2);
    assertThat(slots.stream().filter(slot -> !slot.led()))
        .singleElement()
        .satisfies(slot -> assertThat(slot.pos()).isEqualTo(new Vec3(1, 1, 1)));
  }
}
