package com.shepherdjerred.thestorm.spells.domain.lasting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class ZonesTest {

  private static final Instant NOW = Instant.parse("2026-09-25T12:00:00Z");
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final Duration SECOND = Duration.ofSeconds(1);

  private final List<String> closed = new ArrayList<>();
  private final Zones<String> zones = new Zones<>(closed::add);

  private static Zones.Zone<String> zone(UUID owner, String spell, Duration lasts, String action) {
    return new Zones.Zone<>(
        new Zones.Key(owner, spell),
        new Zones.Anchor.Fixed("minecraft:overworld", new Vec3(0, 64, 0)),
        4,
        SECOND,
        NOW.plus(lasts),
        action);
  }

  @Test
  void aZonePulsesAtOnceThenEveryIntervalUntilItFades() {
    zones.open(zone(ALICE, "staticfield", Duration.ofSeconds(3), "spark"), NOW);

    assertThat(zones.due(NOW)).extracting(Zones.Pulse::index).containsExactly(0);
    assertThat(zones.due(NOW.plusMillis(500))).isEmpty();
    assertThat(zones.due(NOW.plusSeconds(1))).extracting(Zones.Pulse::index).containsExactly(1);
    assertThat(zones.due(NOW.plusSeconds(2))).extracting(Zones.Pulse::index).containsExactly(2);
    assertThat(zones.due(NOW.plusSeconds(3))).isEmpty();
    assertThat(zones.size()).isZero();
    assertThat(closed).containsExactly("spark");
  }

  @Test
  void aLateTickPulsesOnceInsteadOfCatchingUpInABurst() {
    zones.open(zone(ALICE, "cyclone", Duration.ofSeconds(10), "spin"), NOW);
    zones.due(NOW);

    assertThat(zones.due(NOW.plusSeconds(5))).hasSize(1);
    assertThat(zones.due(NOW.plusMillis(5500))).isEmpty();
    assertThat(zones.due(NOW.plusSeconds(6))).hasSize(1);
  }

  @Test
  void castingAgainReplacesTheCastersZoneFromThatSpell() {
    zones.open(zone(ALICE, "whirlpool", Duration.ofSeconds(5), "old"), NOW);
    zones.open(zone(ALICE, "whirlpool", Duration.ofSeconds(5), "new"), NOW);
    zones.open(zone(ALICE, "cyclone", Duration.ofSeconds(5), "other"), NOW);

    assertThat(zones.due(NOW))
        .extracting(pulse -> pulse.zone().action())
        .containsExactly("new", "other");
    assertThat(closed).containsExactly("old");
  }

  @Test
  void leavingClosesOnlyTheLeaversZones() {
    zones.open(zone(ALICE, "mist", Duration.ofSeconds(5), "alice"), NOW);
    zones.open(zone(BOB, "mist", Duration.ofSeconds(5), "bob"), NOW);

    assertThat(zones.closeOwnedBy(ALICE)).hasSize(1);
    assertThat(zones.active(NOW)).extracting(zone -> zone.key().owner()).containsExactly(BOB);
    zones.clear();
    assertThat(zones.size()).isZero();
    assertThat(closed).containsExactly("alice", "bob");
  }

  @Test
  void aZoneNeedsAReachAndAnInterval() {
    var key = new Zones.Key(ALICE, "mist");
    var anchor = new Zones.Anchor.Following();
    assertThatThrownBy(() -> new Zones.Zone<>(key, anchor, 0, SECOND, NOW, "x"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Zones.Zone<>(key, anchor, 3, Duration.ZERO, NOW, "x"))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
