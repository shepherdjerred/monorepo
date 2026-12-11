package com.shepherdjerred.thestorm.spells.domain.control;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class MobControlsTest {

  private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
  private static final UUID CASTER = UUID.fromString("00000000-0000-4000-8000-000000000001");
  private static final UUID OTHER = UUID.fromString("00000000-0000-4000-8000-000000000002");
  private static final UUID ZOMBIE = UUID.fromString("00000000-0000-4000-8000-00000000000a");
  private static final UUID SKELETON = UUID.fromString("00000000-0000-4000-8000-00000000000b");

  private final MobControls controls = new MobControls();

  private static MobControls.Control control(UUID mob, ControlKind kind, UUID caster, int secs) {
    return new MobControls.Control(mob, kind, caster, NOW.plus(Duration.ofSeconds(secs)));
  }

  @Test
  void aNewControlReplacesTheOldOneAndHandsItBackForRestoring() {
    var calm = control(ZOMBIE, ControlKind.CALM, CASTER, 5);

    assertThat(controls.start(calm)).isEmpty();
    assertThat(controls.start(control(ZOMBIE, ControlKind.CHARM, OTHER, 15))).contains(calm);
    assertThat(controls.of(ZOMBIE, NOW)).map(MobControls.Control::kind).contains(ControlKind.CHARM);
  }

  @Test
  void everyEndingReturnsEachControlExactlyOnce() {
    controls.start(control(ZOMBIE, ControlKind.CALM, CASTER, 5));
    controls.start(control(SKELETON, ControlKind.FLEE, OTHER, 10));

    assertThat(controls.expire(NOW.plusSeconds(4))).isEmpty();
    assertThat(controls.expire(NOW.plusSeconds(5)))
        .extracting(MobControls.Control::mob)
        .containsExactly(ZOMBIE);
    assertThat(controls.of(ZOMBIE, NOW)).isEmpty();
    assertThat(controls.releaseCaster(CASTER)).isEmpty();
    assertThat(controls.releaseCaster(OTHER))
        .extracting(MobControls.Control::mob)
        .containsExactly(SKELETON);
    assertThat(controls.isEmpty()).isTrue();
  }

  @Test
  void shutdownAndReleaseEndEverythingStillHeld() {
    controls.start(control(ZOMBIE, ControlKind.CALM, CASTER, 5));
    controls.start(control(SKELETON, ControlKind.CHARM, CASTER, 5));

    assertThat(controls.release(ZOMBIE)).isPresent();
    assertThat(controls.release(ZOMBIE)).isEmpty();
    assertThat(controls.releaseAll())
        .extracting(MobControls.Control::mob)
        .containsExactly(SKELETON);
    assertThat(controls.all()).isEmpty();
  }

  @Test
  void anExpiredControlNoLongerHoldsTheMobEvenBeforeASweep() {
    controls.start(control(ZOMBIE, ControlKind.CALM, CASTER, 5));

    assertThat(controls.of(ZOMBIE, NOW.plusSeconds(5))).isEmpty();
    assertThat(controls.all()).hasSize(1);
  }

  @Test
  void eachKindLetsTheMobDoOnlyWhatItShould() {
    assertThat(ControlKind.CALM.refusesTarget(false)).isTrue();
    assertThat(ControlKind.FLEE.refusesTarget(false)).isTrue();
    assertThat(ControlKind.CHARM.refusesTarget(false)).isFalse();
    assertThat(ControlKind.CHARM.refusesTarget(true)).isTrue();
    assertThat(ControlKind.CALM.endsWhenHurt()).isTrue();
    assertThat(ControlKind.FLEE.endsWhenHurt()).isFalse();
    assertThat(ControlKind.FLEE.stopsFuse()).isTrue();
    assertThat(ControlKind.CHARM.stopsFuse()).isFalse();
    assertThat(ControlKind.CALM.pausesAi()).isTrue();
    assertThat(ControlKind.CHARM.pausesAi()).isFalse();
  }
}
