package com.shepherdjerred.thestorm.stats.adapter.grim;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.when;

import ac.grim.grimac.api.AbstractCheck;
import ac.grim.grimac.api.GrimUser;
import com.shepherdjerred.thestorm.stats.domain.KickExemptionConfig;
import com.shepherdjerred.thestorm.stats.domain.KickExemptions;
import com.shepherdjerred.thestorm.stats.domain.Platform;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;

final class MovementFindingsTest {

  private static final Instant FLAG = Instant.parse("2026-12-18T20:53:00Z");
  private static final UUID PLAYER = UUID.fromString("5c3a6f0e-1d2b-4c8e-9f70-0a1b2c3d4e5f");
  private static final Duration VETERAN = Duration.ofHours(30);
  private static final KickExemptionConfig.TrustedFloating LIMITS =
      new KickExemptionConfig.TrustedFloating(
          List.of(new KickExemptionConfig.Tier(2, 1), new KickExemptionConfig.Tier(20, 3)),
          3,
          5_000L,
          60,
          List.of("Simulation", "GroundSpoof", "Timer", "Phase", "NoFall"));

  private final AtomicReference<Instant> now = new AtomicReference<>(FLAG);
  private KickExemptions exemptions;
  private Logger logger;
  private MovementFindings findings;

  @BeforeEach
  void setUp() {
    exemptions = new KickExemptions(new KickExemptionConfig(6_000L, 2, 5_000L, LIMITS));
    logger = mock(Logger.class);
    findings = new MovementFindings(exemptions, now::get, logger);
  }

  private KickExemptions.FloatingVerdict floatingAt(Instant at) {
    return exemptions.floating(PLAYER, Platform.JAVA, VETERAN, at);
  }

  @Test
  void aMovementCheckFlagStartsTheCooldownAndLogsItOnce() {
    var user = user();
    findings.onFlag(user, check("Simulation"), () -> "offset=0.4", false);
    now.set(FLAG.plusSeconds(5));
    findings.onFlag(user, check("NoFallA"), () -> "", false);

    assertThat(floatingAt(FLAG.plusSeconds(10)))
        .isEqualTo(
            new KickExemptions.FloatingVerdict.Denied(KickExemptions.Denial.MOVEMENT_FINDING));
    assertThat(pausedLines()).isEqualTo(1);
  }

  @Test
  void otherChecksAndCancelledFlagsChangeNothing() {
    var user = user();
    assertThat(findings.onFlag(user, check("Reach"), () -> "", false)).isFalse();
    assertThat(findings.onFlag(user, check("Simulation"), () -> "", true)).isTrue();

    assertThat(floatingAt(FLAG.plusSeconds(10)))
        .isInstanceOf(KickExemptions.FloatingVerdict.Forgiven.class);
    assertThat(pausedLines()).isZero();
  }

  private static GrimUser user() {
    var user = mock(GrimUser.class);
    when(user.getUniqueId()).thenReturn(PLAYER);
    when(user.getName()).thenReturn("Annos01");
    return user;
  }

  private static AbstractCheck check(String name) {
    var check = mock(AbstractCheck.class);
    when(check.getCheckName()).thenReturn(name);
    return check;
  }

  private long pausedLines() {
    return mockingDetails(logger).getInvocations().stream()
        .filter(
            call -> String.valueOf(call.getArguments()[0]).startsWith("floating-allowance-paused"))
        .count();
  }
}
