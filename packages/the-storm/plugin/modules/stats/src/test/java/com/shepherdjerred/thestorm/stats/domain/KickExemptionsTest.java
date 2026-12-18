package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.Locale;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class KickExemptionsTest {

  private static final Instant BLAST = Instant.parse("2026-12-16T09:59:56Z");
  private static final UUID PLAYER = new UUID(0L, 0x901f7180b8202L);
  private static final KickExemptionConfig LIMITS = new KickExemptionConfig(6_000L, 3, 5_000L);

  @Test
  void bedrockFloatingIsForgivenOnlyInsideTheExplosionWindow() {
    var exemptions = new KickExemptions(LIMITS);
    exemptions.explosionHit(PLAYER, BLAST);

    var inside = exemptions.floating(PLAYER, Platform.BEDROCK, BLAST.plusSeconds(5));
    assertThat(inside).isPresent();
    assertThat(inside.orElseThrow().reason())
        .isEqualTo(KickExemptions.Reason.BEDROCK_EXPLOSION_FLOATING);
    assertThat(inside.orElseThrow().firstOfIncident()).isTrue();
    assertThat(inside.orElseThrow().detail()).isEqualTo("explosion 5000ms ago");

    var again = exemptions.floating(PLAYER, Platform.BEDROCK, BLAST.plusMillis(5_050L));
    assertThat(again).isPresent();
    assertThat(again.orElseThrow().firstOfIncident()).isFalse();

    assertThat(exemptions.floating(PLAYER, Platform.BEDROCK, BLAST.plusMillis(6_000L))).isPresent();
    assertThat(exemptions.floating(PLAYER, Platform.BEDROCK, BLAST.plusMillis(6_001L))).isEmpty();
  }

  @Test
  void floatingIsNeverForgivenForJavaPlayersOrWithoutAnExplosion() {
    var exemptions = new KickExemptions(LIMITS);
    assertThat(exemptions.floating(PLAYER, Platform.BEDROCK, BLAST)).isEmpty();

    exemptions.explosionHit(PLAYER, BLAST);
    assertThat(exemptions.floating(PLAYER, Platform.JAVA, BLAST.plusSeconds(1))).isEmpty();
    assertThat(exemptions.floating(PLAYER, Platform.BEDROCK, BLAST.minusSeconds(1))).isEmpty();
    assertThat(exemptions.floating(UUID.randomUUID(), Platform.BEDROCK, BLAST.plusSeconds(1)))
        .isEmpty();
  }

  @Test
  void aLaterExplosionStartsANewIncidentAndAnOlderOneCannotShortenTheWindow() {
    var exemptions = new KickExemptions(LIMITS);
    exemptions.explosionHit(PLAYER, BLAST);
    assertThat(exemptions.floating(PLAYER, Platform.BEDROCK, BLAST.plusSeconds(1))).isPresent();

    var second = BLAST.plusSeconds(4);
    exemptions.explosionHit(PLAYER, second);
    exemptions.explosionHit(PLAYER, BLAST);
    var decision = exemptions.floating(PLAYER, Platform.BEDROCK, BLAST.plusSeconds(9));
    assertThat(decision).isPresent();
    assertThat(decision.orElseThrow().firstOfIncident()).isTrue();
    assertThat(decision.orElseThrow().detail()).isEqualTo("explosion 5000ms ago");
  }

  @Test
  void creativeSpamIsForgivenUpToTheCeilingThenKicks() {
    var exemptions = new KickExemptions(LIMITS);
    for (var i = 1; i <= 3; i++) {
      var decision = exemptions.spam(PLAYER, WorldBucket.CREATIVE, BLAST.plusMillis(i * 10L));
      assertThat(decision).isPresent();
      assertThat(decision.orElseThrow().reason()).isEqualTo(KickExemptions.Reason.CREATIVE_SPAM);
      assertThat(decision.orElseThrow().firstOfIncident()).isEqualTo(i == 1);
      assertThat(decision.orElseThrow().detail())
          .isEqualTo(String.format(Locale.ROOT, "burst %d/3", i));
    }
    assertThat(exemptions.spam(PLAYER, WorldBucket.CREATIVE, BLAST.plusMillis(40L))).isEmpty();
  }

  @Test
  void aQuietGapEndsTheBurstButSteadySpamNeverDoes() {
    var exemptions = new KickExemptions(LIMITS);
    var at = BLAST;
    for (var i = 0; i < 3; i++) {
      at = at.plusMillis(4_000L);
      assertThat(exemptions.spam(PLAYER, WorldBucket.CREATIVE, at)).isPresent();
    }
    assertThat(exemptions.spam(PLAYER, WorldBucket.CREATIVE, at.plusMillis(4_000L))).isEmpty();

    var fresh = new KickExemptions(LIMITS);
    for (var i = 0; i < 3; i++) {
      assertThat(fresh.spam(PLAYER, WorldBucket.CREATIVE, BLAST)).isPresent();
    }
    var afterGap = fresh.spam(PLAYER, WorldBucket.CREATIVE, BLAST.plusMillis(5_001L));
    assertThat(afterGap).isPresent();
    assertThat(afterGap.orElseThrow().firstOfIncident()).isTrue();
  }

  @Test
  void spamOutsideTheCreativeWorldIsNeverForgiven() {
    var exemptions = new KickExemptions(LIMITS);
    for (var world : WorldBucket.values()) {
      if (world != WorldBucket.CREATIVE) {
        assertThat(exemptions.spam(PLAYER, world, BLAST)).as(world.name()).isEmpty();
      }
    }
    assertThat(exemptions.spam(PLAYER, WorldBucket.CREATIVE, BLAST).orElseThrow().detail())
        .isEqualTo("burst 1/3");
  }

  @Test
  void forgettingAPlayerClearsTheirExplosionAndBurst() {
    var exemptions = new KickExemptions(LIMITS);
    exemptions.explosionHit(PLAYER, BLAST);
    exemptions.spam(PLAYER, WorldBucket.CREATIVE, BLAST);
    exemptions.forget(PLAYER);
    assertThat(exemptions.floating(PLAYER, Platform.BEDROCK, BLAST.plusSeconds(1))).isEmpty();
    assertThat(exemptions.spam(PLAYER, WorldBucket.CREATIVE, BLAST).orElseThrow().detail())
        .isEqualTo("burst 1/3");
  }

  @Test
  void invalidBeaconEffectsAreAlwaysForgiven() {
    var decision = KickExemptions.invalidBeaconEffect(0);
    assertThat(decision.reason()).isEqualTo(KickExemptions.Reason.INVALID_BEACON_EFFECT);
    assertThat(decision.firstOfIncident()).isTrue();
    assertThat(decision.detail()).isEqualTo("pyramid tier 0");
  }

  @Test
  void configRejectsWindowsThatCouldNeverApplyAndUnboundedLimits() {
    assertThatThrownBy(() -> new KickExemptionConfig(4_000L, 3, 5_000L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("floating limit");
    assertThatThrownBy(() -> new KickExemptionConfig(15_001L, 3, 5_000L))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new KickExemptionConfig(6_000L, 0, 5_000L))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new KickExemptionConfig(6_000L, 10_001, 5_000L))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new KickExemptionConfig(6_000L, 3, 0L))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new KickExemptionConfig(6_000L, 3, 60_001L))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void evidenceShowsAForgivenKickFirst() {
    var evidence =
        KickEvidence.EMPTY
            .withDamage(BLAST, "BLOCK_EXPLOSION 3.0")
            .withExemption(BLAST.plusSeconds(5), "bedrock_explosion_floating explosion 5000ms ago");
    assertThat(evidence.summary(BLAST.plusSeconds(6)))
        .isEqualTo(
            "exempted=bedrock_explosion_floating explosion 5000ms ago 1000ms ago;"
                + " damage=BLOCK_EXPLOSION 3.0 6000ms ago");
  }
}
