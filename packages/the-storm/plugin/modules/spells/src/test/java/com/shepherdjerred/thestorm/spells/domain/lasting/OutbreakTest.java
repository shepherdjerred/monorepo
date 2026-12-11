package com.shepherdjerred.thestorm.spells.domain.lasting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Plague's spread from host to host, and a travelling zone's path. */
final class OutbreakTest {

  private static final UUID FIRST = new UUID(0, 1);
  private static final UUID NEAR = new UUID(0, 2);
  private static final UUID NEARER = new UUID(0, 3);
  private static final UUID FAR = new UUID(0, 4);

  private static Outbreak.Candidate at(UUID id, double x) {
    return new Outbreak.Candidate(id, new Vec3(x, 64, 0));
  }

  @Test
  void eachCarrierPassesItToTheNearestNewCreatureWithinReach() {
    var outbreak = new Outbreak(FIRST, 5, 3);

    var caught =
        outbreak.spread(
            Map.of(FIRST, new Vec3(0, 64, 0)),
            List.of(at(FIRST, 0), at(NEAR, 2.5), at(NEARER, 1), at(FAR, 4)));

    assertThat(caught).containsExactly(NEARER);
    assertThat(outbreak.hosts()).containsExactly(FIRST, NEARER);
  }

  @Test
  void itStopsAtItsHostLimitAndNeverReinfects() {
    var outbreak = new Outbreak(FIRST, 2, 3);
    var everyone = List.of(at(FIRST, 0), at(NEAR, 1), at(NEARER, 2));

    var first = outbreak.spread(Map.of(FIRST, new Vec3(0, 64, 0)), everyone);
    var second =
        outbreak.spread(Map.of(FIRST, new Vec3(0, 64, 0), NEAR, new Vec3(1, 64, 0)), everyone);

    assertThat(first).containsExactly(NEAR);
    assertThat(outbreak.full()).isTrue();
    assertThat(second).isEmpty();
  }

  @Test
  void aCuredOrDeadHostDoesNotSpread() {
    var outbreak = new Outbreak(FIRST, 5, 3);

    assertThat(outbreak.spread(Map.of(), List.of(at(NEAR, 1)))).isEmpty();
  }

  @Test
  void anOutbreakNeedsHostsAndReach() {
    assertThatThrownBy(() -> new Outbreak(FIRST, 0, 3))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Outbreak(FIRST, 2, 0))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void aTravellingZoneMovesAStepEachPulse() {
    var travel = new Travel(new Vec3(1, 64, 1), new Vec3(0.5, 0, 0));

    assertThat(travel.at(0)).isEqualTo(new Vec3(1, 64, 1));
    assertThat(travel.at(4)).isEqualTo(new Vec3(3, 64, 1));
    assertThatThrownBy(() -> travel.at(-1)).isInstanceOf(IllegalArgumentException.class);
  }
}
