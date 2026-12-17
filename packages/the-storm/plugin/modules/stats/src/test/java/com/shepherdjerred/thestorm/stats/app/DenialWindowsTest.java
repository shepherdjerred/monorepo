package com.shepherdjerred.thestorm.stats.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Act;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Land;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Reason;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Protection refusal totals become one storm-stats event per window, holding only new counts. */
final class DenialWindowsTest {

  private static final Instant START = Instant.parse("2026-12-16T18:00:00Z");
  private static final UUID ID = UUID.fromString("11111111-2222-4333-8444-555555555555");

  @Test
  void eachWindowSendsWhatItsKeysGainedAndQuietWindowsSendNothing() {
    var denials = new ProtectionDenials(new GameMetrics());
    var windows = new DenialWindows(START);
    denials.record(Act.BREAK, Reason.CLAIM, Land.TOWN);
    denials.record(Act.BREAK, Reason.CLAIM, Land.TOWN);
    denials.record(Act.LOCK, Reason.LOCKED, Land.NONE);

    var first = windows.close(START.plusSeconds(300), denials.totals(), ID).orElseThrow();
    assertThat(first.windowStart()).isEqualTo("2026-12-16T18:00:00Z");
    assertThat(first.occurredAt()).isEqualTo("2026-12-16T18:05:00Z");
    assertThat(first.denials())
        .containsExactly(
            new StatsWire.ProtectionDenialRow("break", "claim", "town", 2L),
            new StatsWire.ProtectionDenialRow("lock", "locked", "none", 1L));

    assertThat(windows.close(START.plusSeconds(600), denials.totals(), ID)).isEmpty();

    denials.record(Act.BREAK, Reason.CLAIM, Land.TOWN);
    var third = windows.close(START.plusSeconds(900), denials.totals(), ID).orElseThrow();
    assertThat(third.windowStart()).isEqualTo("2026-12-16T18:10:00Z");
    assertThat(third.denials())
        .containsExactly(new StatsWire.ProtectionDenialRow("break", "claim", "town", 1L));
  }
}
