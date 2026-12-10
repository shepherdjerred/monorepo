package com.shepherdjerred.thestorm.spells.domain.lasting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.data.Offset.offset;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class HeldModifiersAndClimbTest {

  private static final Instant NOW = Instant.parse("2026-09-25T12:00:00Z");
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final String SCALE = "minecraft:scale";

  @Test
  void spellModifierKeysAreRecognisableLeftovers() {
    assertThat(HeldModifiers.keyFor("pixie")).isEqualTo("spell_pixie");
    assertThat(HeldModifiers.isSpellKey("thestorm", "spell_pixie")).isTrue();
    assertThat(HeldModifiers.isSpellKey("thestorm", "skill_strength")).isFalse();
    assertThat(HeldModifiers.isSpellKey("minecraft", "spell_pixie")).isFalse();
    assertThatThrownBy(() -> new HeldModifiers.Held(ALICE, SCALE, "pixie"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void modifiersExpireOrAreReleasedWithTheirHolder() {
    var held = new HeldModifiers();
    var alice = new HeldModifiers.Held(ALICE, SCALE, "spell_pixie");
    var bob = new HeldModifiers.Held(BOB, SCALE, "spell_pixie");
    held.hold(alice, Duration.ofSeconds(30), NOW);
    held.hold(bob, Duration.ofSeconds(60), NOW);

    assertThat(held.holds(alice, NOW)).isTrue();
    assertThat(held.expire(NOW.plusSeconds(30))).containsExactly(alice);
    assertThat(held.release(BOB, NOW)).containsExactly(bob);
    assertThat(held.holders()).isEmpty();

    held.hold(alice, Duration.ofSeconds(30), NOW);
    assertThat(held.releaseAll(NOW)).containsExactly(alice);
    assertThat(held.holders()).isEmpty();
  }

  @Test
  void aCrawlerClimbsAWallAndClingsWhileSneaking() {
    assertThat(Climb.upward(false, false, 0.1)).isEmpty();
    assertThat(Climb.upward(true, false, -0.5)).hasValue(Climb.SPEED);
    assertThat(Climb.upward(true, false, 0.42)).hasValue(0.42);
    assertThat(Climb.upward(true, true, -0.5)).hasValue(0);
  }

  @Test
  void feelersReachInFrontAtShinAndChestHeight() {
    var feet = new Vec3(0.5, 64, 0.5);

    var facingEast = Climb.feelers(feet, -90);

    assertThat(facingEast).hasSize(2);
    assertThat(facingEast)
        .allSatisfy(point -> assertThat(point.x()).isCloseTo(0.5 + Climb.REACH, offset(1.0e-9)));
    assertThat(facingEast).extracting(Vec3::y).containsExactly(64.1, 65.0);
  }
}
