package com.shepherdjerred.thestorm.sndbots.domain.reflex;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Memory;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Sighting;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Suspicion;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class ReflexInputTest {

  /**
   * Found by fighting one seed in two processes: of two enemies exactly as near, which one a bot
   * turned to followed the order an unordered map happened to have in that process.
   */
  @Test
  void ofTwoEquallyNearEnemiesTheThreatIsAlwaysTheFirst() {
    var self = Fixtures.combatant(0, Fixtures.RED, Vec3.ZERO);
    for (var id = 1; id < 20; id++) {
      var first = new Vec3(2, 0, 1);
      var memory =
          new Memory(
              Map.of(
                  new CombatantId(id), at(first), new CombatantId(id + 1), at(new Vec3(1, 0, 2))));
      var percept = new Percept(new PerceptionState(memory, Suspicion.NONE), List.of(), 10);
      assertThat(ReflexInput.threat(self, percept)).contains(first);
    }
  }

  private static Sighting at(Vec3 pos) {
    return new Sighting(pos, Vec3.ZERO, 10, 1, true, true);
  }
}
