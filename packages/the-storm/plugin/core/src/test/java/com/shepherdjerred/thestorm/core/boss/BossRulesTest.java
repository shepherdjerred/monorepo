package com.shepherdjerred.thestorm.core.boss;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class BossRulesTest {
  private static final Instant T0 = Instant.parse("2026-01-01T00:00:00Z");
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID CAROL = new UUID(0, 3);
  private static final UUID DAVE = new UUID(0, 4);

  private record Ability(String name, Duration cooldown) {}

  @Test
  void abilitiesFireOneCooldownAfterTheBossSpawns() {
    var slam = new Ability("slam", Duration.ofSeconds(10));
    var aura = new Ability("aura", Duration.ofSeconds(15));
    var clock = AbilityClock.start(List.of(slam, aura), Ability::cooldown, T0);

    var early = clock.fire(T0.plusSeconds(9));
    assertThat(early.due()).isEmpty();

    var first = early.clock().fire(T0.plusSeconds(10));
    assertThat(first.due()).containsExactly(slam);

    var both = first.clock().fire(T0.plusSeconds(20));
    assertThat(both.due()).containsExactly(slam, aura);

    assertThat(both.clock().fire(T0.plusSeconds(29)).due()).isEmpty();
    assertThat(both.clock().fire(T0.plusSeconds(30)).due()).containsExactly(slam);
  }

  @Test
  void aLateCheckFiresOnceRatherThanCatchingUp() {
    var slam = new Ability("slam", Duration.ofSeconds(10));
    var clock = AbilityClock.start(List.of(slam), Ability::cooldown, T0);

    var late = clock.fire(T0.plusSeconds(55));

    assertThat(late.due()).containsExactly(slam);
    assertThat(late.clock().nextAt()).containsExactly(T0.plusSeconds(65));
  }

  @Test
  void aClockNeedsATimePerAbility() {
    assertThatThrownBy(() -> new AbilityClock<>(List.of("slam"), List.of(), List.of()))
        .isInstanceOf(IllegalArgumentException.class);
  }

  private static final Map<UUID, Point> FIGHTERS =
      Map.of(
          ALICE, new Point(3, 0, 0),
          BOB, new Point(6, 0, 0),
          CAROL, new Point(9, 0, 0),
          DAVE, new Point(-20, 0, 0));

  @Test
  void areaAbilitiesHitEveryoneInRangeNearestFirst() {
    assertThat(Targets.within(new Point(0, 0, 0), FIGHTERS, 6.5)).containsExactly(ALICE, BOB);
    assertThat(Targets.within(new Point(0, 0, 0), FIGHTERS, 1)).isEmpty();
    assertThat(Targets.nearest(new Point(0, 0, 0), FIGHTERS, 100)).contains(ALICE);
  }

  @Test
  void chainLightningJumpsFromEachVictimToTheNext() {
    var chain = Targets.chain(new Point(0, 0, 0), FIGHTERS, 4, 5);

    assertThat(chain).containsExactly(ALICE, BOB, CAROL);
  }

  @Test
  void chainLightningStopsAfterItsJumps() {
    assertThat(Targets.chain(new Point(0, 0, 0), FIGHTERS, 4, 1)).containsExactly(ALICE, BOB);
    assertThat(Targets.chain(new Point(0, 0, 0), FIGHTERS, 4, 0)).containsExactly(ALICE);
  }

  @Test
  void chainLightningNeedsSomeoneInRangeToStart() {
    assertThat(Targets.chain(new Point(0, 0, 0), FIGHTERS, 2, 5)).isEmpty();
  }

  @Test
  void tiesGoToTheLowerId() {
    var tied = Map.of(BOB, new Point(1, 0, 0), ALICE, new Point(-1, 0, 0));

    assertThat(Targets.within(new Point(0, 0, 0), tied, 5)).containsExactly(ALICE, BOB);
  }

  @Test
  void aSlamPushesAwayFromTheBoss() {
    var push = Push.away(new Point(0, 64, 0), new Point(3, 64, 4), 2);

    assertThat(push.x()).isCloseTo(1.2, within(1e-9));
    assertThat(push.z()).isCloseTo(1.6, within(1e-9));
    assertThat(push.y()).isCloseTo(0.75, within(1e-9));
  }

  @Test
  void aSlamOnTopOfTheBossOnlyLifts() {
    var push = Push.away(new Point(0, 64, 0), new Point(0, 66, 0), 1);

    assertThat(push).isEqualTo(new Push(0, 0.55, 0));
  }

  @Test
  void theLiftIsCapped() {
    assertThat(Push.away(new Point(0, 0, 0), new Point(1, 0, 0), 10).y()).isEqualTo(Push.MAX_LIFT);
    assertThatThrownBy(() -> Push.away(new Point(0, 0, 0), new Point(1, 0, 0), -1))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
