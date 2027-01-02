package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Where the squad a human leads stands. */
final class AccompanyTest {

  /**
   * Where each of {@code squad} is to stand by a leader in the open who looks along {@code yaw}.
   */
  private static Map<CombatantId, Vec3> places(List<CombatantView> squad, double yaw) {
    var places = new HashMap<CombatantId, Vec3>();
    for (var situation : Led.situations(squad, yaw)) {
      var bot = situation.self();
      places.put(bot.id(), Accompany.point(situation, Led.CONTEXT, Led.slot(bot)));
    }
    return places;
  }

  @ParameterizedTest
  @ValueSource(doubles = {0, 37, 90, 135, 180, -90, -45})
  void aSquadStandsBesideAndBehindItsLeaderNeverAhead(double yaw) {
    var around = Led.OPEN.plus(2, 0, 0);
    var places = places(Led.squad(around, around, around, around, around), yaw);
    var aim = new Facing(yaw, 0).direction();
    assertThat(places.values())
        .doesNotHaveDuplicates()
        .allSatisfy(at -> {
          var away = at.minus(Led.OPEN).horizontal();
          assertThat(away.length()).isBetween(1.5, 8.0);
          assertThat(away.normalized().dot(aim)).isLessThan(0.3);
        });
  }

  @Test
  void nobodyCrossesOverWhenTheLeaderTurnsRound() {
    var before = places(Led.squad(Led.OPEN.plus(3, 0, 0), Led.OPEN.plus(-3, 0, 0)), 0);
    var after =
        places(
            List.of(
                combatant(0, RED, before.getOrDefault(new CombatantId(0), Led.OPEN)),
                combatant(1, RED, before.getOrDefault(new CombatantId(1), Led.OPEN))),
            180);
    before.forEach((bot, at) ->
        assertThat(after.getOrDefault(bot, Led.OPEN).horizontalDistance(at)).isLessThan(3.5));
  }

  @ParameterizedTest
  @ValueSource(ints = {3, 5})
  void anOddSquadKeepsToItsSidesWhenTheLeaderTurnsRound(int size) {
    var crowd = IntStream.range(0, size).mapToObj(n -> Led.OPEN.plus(n - 2.2, 0, -2));
    var before = places(Led.squad(crowd.toArray(Vec3[]::new)), 0);
    var standing =
        IntStream.range(0, size)
            .mapToObj(n -> before.getOrDefault(new CombatantId(n), Led.OPEN))
            .toArray(Vec3[]::new);
    var after = places(Led.squad(standing), 180);
    before.forEach((bot, at) ->
        assertThat((after.getOrDefault(bot, Led.OPEN).x() - Led.OPEN.x()) * (at.x() - Led.OPEN.x()))
            .isPositive());
  }
}
