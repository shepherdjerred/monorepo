package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class KickExemptionsTest {

  private static final Instant BLAST = Instant.parse("2026-12-16T09:59:56Z");
  private static final UUID PLAYER = new UUID(0L, 0x901f7180b8202L);
  static final KickExemptionConfig.TrustedFloating TRUSTED =
      new KickExemptionConfig.TrustedFloating(
          List.of(
              new KickExemptionConfig.Tier(2, 1),
              new KickExemptionConfig.Tier(10, 2),
              new KickExemptionConfig.Tier(20, 3)),
          3,
          5_000L,
          60,
          List.of("Simulation", "GroundSpoof", "Timer", "Phase", "NoFall"));
  private static final KickExemptionConfig LIMITS =
      new KickExemptionConfig(6_000L, 3, 5_000L, TRUSTED);

  @Test
  void bedrockFloatingIsForgivenOnlyInsideTheExplosionWindow() {
    var exemptions = new KickExemptions(LIMITS);
    exemptions.explosionHit(PLAYER, BLAST);

    var inside =
        forgiven(
            exemptions.floating(PLAYER, Platform.BEDROCK, Duration.ZERO, BLAST.plusSeconds(5)));
    assertThat(inside).isPresent();
    assertThat(inside.orElseThrow().reason())
        .isEqualTo(KickExemptions.Reason.BEDROCK_EXPLOSION_FLOATING);
    assertThat(inside.orElseThrow().firstOfIncident()).isTrue();
    assertThat(inside.orElseThrow().detail()).isEqualTo("explosion 5000ms ago");

    var again =
        forgiven(
            exemptions.floating(PLAYER, Platform.BEDROCK, Duration.ZERO, BLAST.plusMillis(5_050L)));
    assertThat(again).isPresent();
    assertThat(again.orElseThrow().firstOfIncident()).isFalse();

    assertThat(
            forgiven(
                exemptions.floating(
                    PLAYER, Platform.BEDROCK, Duration.ZERO, BLAST.plusMillis(6_000L))))
        .isPresent();
    assertThat(
            forgiven(
                exemptions.floating(
                    PLAYER, Platform.BEDROCK, Duration.ZERO, BLAST.plusMillis(6_001L))))
        .isEmpty();
  }

  @Test
  void floatingIsNeverForgivenForJavaPlayersOrWithoutAnExplosion() {
    var exemptions = new KickExemptions(LIMITS);
    assertThat(forgiven(exemptions.floating(PLAYER, Platform.BEDROCK, Duration.ZERO, BLAST)))
        .isEmpty();

    exemptions.explosionHit(PLAYER, BLAST);
    assertThat(
            forgiven(
                exemptions.floating(PLAYER, Platform.JAVA, Duration.ZERO, BLAST.plusSeconds(1))))
        .isEmpty();
    assertThat(
            forgiven(
                exemptions.floating(
                    PLAYER, Platform.BEDROCK, Duration.ZERO, BLAST.minusSeconds(1))))
        .isEmpty();
    assertThat(
            forgiven(
                exemptions.floating(
                    UUID.randomUUID(), Platform.BEDROCK, Duration.ZERO, BLAST.plusSeconds(1))))
        .isEmpty();
  }

  @Test
  void aLaterExplosionStartsANewIncidentAndAnOlderOneCannotShortenTheWindow() {
    var exemptions = new KickExemptions(LIMITS);
    exemptions.explosionHit(PLAYER, BLAST);
    assertThat(
            forgiven(
                exemptions.floating(PLAYER, Platform.BEDROCK, Duration.ZERO, BLAST.plusSeconds(1))))
        .isPresent();

    var second = BLAST.plusSeconds(4);
    exemptions.explosionHit(PLAYER, second);
    exemptions.explosionHit(PLAYER, BLAST);
    var decision =
        forgiven(
            exemptions.floating(PLAYER, Platform.BEDROCK, Duration.ZERO, BLAST.plusSeconds(9)));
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
    assertThat(
            forgiven(
                exemptions.floating(PLAYER, Platform.BEDROCK, Duration.ZERO, BLAST.plusSeconds(1))))
        .isEmpty();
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
    assertThatThrownBy(() -> new KickExemptionConfig(4_000L, 3, 5_000L, TRUSTED))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("floating limit");
    assertThatThrownBy(() -> new KickExemptionConfig(15_001L, 3, 5_000L, TRUSTED))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new KickExemptionConfig(6_000L, 0, 5_000L, TRUSTED))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new KickExemptionConfig(6_000L, 10_001, 5_000L, TRUSTED))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new KickExemptionConfig(6_000L, 3, 0L, TRUSTED))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new KickExemptionConfig(6_000L, 3, 60_001L, TRUSTED))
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

  private static final UUID REGULAR = UUID.fromString("5c3a6f0e-1d2b-4c8e-9f70-0a1b2c3d4e5f");

  private static KickExemptions.FloatingVerdict trusted(
      KickExemptions exemptions, Duration playtime, Instant at) {
    return exemptions.floating(REGULAR, Platform.JAVA, playtime, at);
  }

  private static KickExemptions.FloatingVerdict.Denied denied(KickExemptions.Denial denial) {
    return new KickExemptions.FloatingVerdict.Denied(denial);
  }

  /** Forgiven floating episodes, each a new one 6 s after the last, until one is denied. */
  private static int episodesForgiven(KickExemptions exemptions, Duration playtime, Instant from) {
    var forgiven = 0;
    for (var i = 0; i < 10; i++) {
      if (forgiven(trusted(exemptions, playtime, from.plusSeconds(6L * i))).isEmpty()) {
        return forgiven;
      }
      forgiven++;
    }
    return forgiven;
  }

  @Test
  void eachPlaytimeTierForgivesItsHourlyRate() {
    assertThat(trusted(new KickExemptions(LIMITS), Duration.ofMinutes(119), BLAST))
        .isEqualTo(denied(KickExemptions.Denial.BELOW_THRESHOLD));
    assertThat(episodesForgiven(new KickExemptions(LIMITS), Duration.ZERO, BLAST)).isZero();
    assertThat(episodesForgiven(new KickExemptions(LIMITS), Duration.ofHours(2), BLAST))
        .isEqualTo(1);
    assertThat(episodesForgiven(new KickExemptions(LIMITS), Duration.ofHours(9), BLAST))
        .isEqualTo(1);
    assertThat(episodesForgiven(new KickExemptions(LIMITS), Duration.ofHours(10), BLAST))
        .isEqualTo(2);
    assertThat(episodesForgiven(new KickExemptions(LIMITS), Duration.ofHours(20), BLAST))
        .isEqualTo(3);
    assertThat(episodesForgiven(new KickExemptions(LIMITS), Duration.ofHours(5_000), BLAST))
        .isEqualTo(3);
  }

  @Test
  void theFourthEpisodeWithinAnHourAtTwentyHoursKicksAndTokensRefillContinuously() {
    var exemptions = new KickExemptions(LIMITS);
    var regular = Duration.ofHours(20);
    for (var i = 0; i < 3; i++) {
      var verdict = forgiven(trusted(exemptions, regular, BLAST.plusSeconds(6L * i)));
      assertThat(verdict).isPresent();
      assertThat(verdict.orElseThrow().reason()).isEqualTo(KickExemptions.Reason.TRUSTED_FLOATING);
      assertThat(verdict.orElseThrow().firstOfIncident()).isTrue();
    }
    assertThat(trusted(exemptions, regular, BLAST.plusSeconds(18)))
        .isEqualTo(denied(KickExemptions.Denial.NO_TOKENS));
    // Three per hour refill one token every 20 minutes.
    assertThat(trusted(exemptions, regular, BLAST.plusSeconds(19 * 60)))
        .isEqualTo(denied(KickExemptions.Denial.NO_TOKENS));
    assertThat(forgiven(trusted(exemptions, regular, BLAST.plusSeconds(20 * 60 + 12)))).isPresent();
    assertThat(trusted(exemptions, regular, BLAST.plusSeconds(20 * 60 + 18)))
        .isEqualTo(denied(KickExemptions.Denial.NO_TOKENS));
  }

  @Test
  void repeatsOfOneEpisodeShareItsTokenOnlyWithinTheIncidentWindow() {
    var exemptions = new KickExemptions(LIMITS);
    var regular = Duration.ofHours(2);
    var first = forgiven(trusted(exemptions, regular, BLAST)).orElseThrow();
    assertThat(first.firstOfIncident()).isTrue();
    assertThat(first.detail()).isEqualTo("token spent, 0.00/1 left, playtime 2h");
    var repeat = forgiven(trusted(exemptions, regular, BLAST.plusMillis(5_000L))).orElseThrow();
    assertThat(repeat.firstOfIncident()).isFalse();
    assertThat(trusted(exemptions, regular, BLAST.plusMillis(5_001L)))
        .isEqualTo(denied(KickExemptions.Denial.NO_TOKENS));
  }

  @Test
  void aMovementFindingBlocksForgivenessForTheCooldownThenTheBucketRefillsFromItsEnd() {
    var exemptions = new KickExemptions(LIMITS);
    var regular = Duration.ofHours(20);
    assertThat(forgiven(trusted(exemptions, regular, BLAST))).isPresent();
    assertThat(exemptions.movementFinding(REGULAR, BLAST.plusSeconds(1))).isTrue();
    assertThat(exemptions.movementFinding(REGULAR, BLAST.plusSeconds(2))).isFalse();

    // The finding also ends the episode that was being forgiven.
    assertThat(trusted(exemptions, regular, BLAST.plusSeconds(3)))
        .isEqualTo(denied(KickExemptions.Denial.MOVEMENT_FINDING));
    var cooldownEnd = BLAST.plusSeconds(2).plus(Duration.ofMinutes(60));
    assertThat(trusted(exemptions, regular, cooldownEnd.minusSeconds(1)))
        .isEqualTo(denied(KickExemptions.Denial.MOVEMENT_FINDING));
    assertThat(trusted(exemptions, regular, cooldownEnd.plusSeconds(1)))
        .isEqualTo(denied(KickExemptions.Denial.NO_TOKENS));
    assertThat(forgiven(trusted(exemptions, regular, cooldownEnd.plusSeconds(20 * 60))))
        .isPresent();
  }

  @Test
  void quittingAndRejoiningRefillsNothingAndKeepsTheCooldown() {
    var exemptions = new KickExemptions(LIMITS);
    var regular = Duration.ofHours(2);
    assertThat(forgiven(trusted(exemptions, regular, BLAST))).isPresent();
    exemptions.forget(REGULAR);
    assertThat(trusted(exemptions, regular, BLAST.plusSeconds(10)))
        .isEqualTo(denied(KickExemptions.Denial.NO_TOKENS));

    var flagged = new KickExemptions(LIMITS);
    flagged.movementFinding(REGULAR, BLAST);
    flagged.forget(REGULAR);
    assertThat(flagged.floating(REGULAR, Platform.JAVA, regular, BLAST.plusSeconds(10)))
        .isEqualTo(denied(KickExemptions.Denial.MOVEMENT_FINDING));
  }

  @Test
  void theBedrockExplosionRuleComesFirstAndSpendsNoToken() {
    var exemptions = new KickExemptions(LIMITS);
    var regular = Duration.ofHours(2);
    exemptions.explosionHit(PLAYER, BLAST);
    for (var tick = 0; tick < 3; tick++) {
      var decision =
          forgiven(
              exemptions.floating(PLAYER, Platform.BEDROCK, regular, BLAST.plusSeconds(4 + tick)));
      assertThat(decision.orElseThrow().reason())
          .isEqualTo(KickExemptions.Reason.BEDROCK_EXPLOSION_FLOATING);
    }
    var afterWindow =
        forgiven(exemptions.floating(PLAYER, Platform.BEDROCK, regular, BLAST.plusSeconds(30)));
    assertThat(afterWindow.orElseThrow().reason())
        .isEqualTo(KickExemptions.Reason.TRUSTED_FLOATING);
  }

  @Test
  void pruneDropsOnlyStateThatNoLongerChangesADecision() {
    var exemptions = new KickExemptions(LIMITS);
    var regular = Duration.ofHours(2);
    assertThat(forgiven(trusted(exemptions, regular, BLAST))).isPresent();
    exemptions.prune(BLAST.plusSeconds(30 * 60));
    assertThat(exemptions.trackedFloatingPlayers()).isEqualTo(1);
    exemptions.prune(BLAST.plusSeconds(60 * 60));
    assertThat(exemptions.trackedFloatingPlayers()).isZero();
    assertThat(forgiven(trusted(exemptions, regular, BLAST.plusSeconds(60 * 60 + 1)))).isPresent();

    exemptions.movementFinding(REGULAR, BLAST.plusSeconds(2 * 60 * 60));
    exemptions.prune(BLAST.plusSeconds(2 * 60 * 60 + 59 * 60));
    assertThat(trusted(exemptions, regular, BLAST.plusSeconds(2 * 60 * 60 + 59 * 60)))
        .isEqualTo(denied(KickExemptions.Denial.MOVEMENT_FINDING));
    exemptions.prune(BLAST.plusSeconds(4 * 60 * 60 + 1));
    assertThat(exemptions.trackedFloatingPlayers()).isZero();
  }

  static Optional<KickExemptions.Decision> forgiven(KickExemptions.FloatingVerdict verdict) {
    return verdict instanceof KickExemptions.FloatingVerdict.Forgiven forgiven
        ? Optional.of(forgiven.decision())
        : Optional.empty();
  }
}
