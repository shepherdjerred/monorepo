package com.shepherdjerred.thestorm.stats.app;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.essentials.app.ConnectionLatency;
import com.shepherdjerred.thestorm.stats.domain.EndReason;
import com.shepherdjerred.thestorm.stats.domain.GameModeBucket;
import com.shepherdjerred.thestorm.stats.domain.Platform;
import com.shepherdjerred.thestorm.stats.domain.SessionLedger;
import com.shepherdjerred.thestorm.stats.domain.WorldBucket;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

final class ConnectionDiagnosticsTest {
  private static final UUID PLAYER = UUID.fromString("aaaaaaaa-0000-4000-8000-000000000001");
  private static final UUID SESSION = UUID.fromString("bbbbbbbb-0000-4000-8000-000000000002");
  private static final UUID REPORT = UUID.fromString("abcdef01-2345-4000-8000-000000000003");
  private final AtomicLong millis = new AtomicLong();
  private final ConnectionDiagnostics diagnostics =
      new ConnectionDiagnostics(() -> Instant.ofEpochMilli(millis.get()));

  @Test
  void matchesOnlyRepliesToPendingChallengesAndIncludesSilence() {
    var trace = start();
    trace.sent(5000, true, null);
    trace.sent(8, false, 42L);
    trace.received(8, 77L);
    assertThat(trace.lastReply()).isNull();
    millis.set(120);
    trace.received(8, 42L);
    millis.set(200);
    trace.received(8, 42L);
    trace.sent(8, false, 43L);
    millis.set(2_500);
    assertThat(trace.lastReply()).isEqualTo(new ConnectionLatency.Reply(120, 2380));
    assertThat(trace.samples(millis.get()))
        .containsExactly(
            new ConnectionWire.Sample(
                2,
                new ConnectionWire.Keepalives(2, 1, 120L, 800L),
                new ConnectionWire.Traffic(1, 5016L, 24L)),
            new ConnectionWire.Sample(
                1,
                new ConnectionWire.Keepalives(0, 0, null, 1800L),
                new ConnectionWire.Traffic(0, 0L, 0L)),
            new ConnectionWire.Sample(
                0,
                new ConnectionWire.Keepalives(0, 0, null, 2300L),
                new ConnectionWire.Traffic(0, 0L, 0L)));
  }

  @Test
  void rotationDropsOldBucketsAndBoundsEvenVeryLongQuietGaps() {
    var trace = start();
    for (long i = 0; i < 100; i++) {
      millis.set(i * 1000);
      trace.sent(8, false, i);
    }
    trace.received(8, 0L);
    assertThat(trace.lastReply()).isNull();
    var samples = trace.samples(millis.get());
    assertThat(samples).hasSize(90);
    assertThat(samples.getFirst().ageSeconds()).isEqualTo(89);
    assertThat(samples.getLast().ageSeconds()).isZero();
    assertThat(trace.samples(12_345_678L))
        .hasSize(90)
        .allMatch(sample -> sample.traffic().outboundBytes() == 0);
  }

  @Test
  void sendsOnlyNegotiatedTimeoutEvidenceAndDropsOldSessionState() {
    var transport = mock(StatsTransport.class);
    when(transport.supportsConnectionDiagnostics())
        .thenReturn(CompletableFuture.completedFuture(false))
        .thenReturn(CompletableFuture.completedFuture(true));
    diagnostics.negotiate(transport);
    start();
    assertThat(diagnostics.finish(end(EndReason.TIMEOUT), () -> REPORT)).isEmpty();
    diagnostics.negotiate(transport);
    start();
    assertThat(diagnostics.finish(end(EndReason.DISCONNECT), () -> REPORT)).isEmpty();
    var trace = start();
    trace.sent(8, false, 123L);
    millis.set(40);
    trace.received(8, 123L);
    var draft = diagnostics.finish(end(EndReason.TIMEOUT), () -> REPORT).orElseThrow();
    assertThat(draft)
        .isInstanceOfSatisfying(
            StatsWrite.OutboxDraft.Ready.class,
            ready -> {
              assertThat(ready.wireEvent())
                  .isInstanceOfSatisfying(
                      ConnectionWire.Event.class,
                      event -> {
                        assertThat(event.eventId()).isEqualTo(REPORT.toString());
                        assertThat(event.report().session().sessionId())
                            .isEqualTo(SESSION.toString());
                        assertThat(event.report().samples().getFirst().keepalives().lastRttMs())
                            .isEqualTo(40);
                      });
            });
    assertThat(diagnostics.read(PLAYER)).isEmpty();
    start();
    assertThat(diagnostics.read(PLAYER))
        .contains(new ConnectionLatency.Reading(null, "ABCDEF012345"));
    millis.set(1_000_000);
    assertThat(diagnostics.read(PLAYER)).contains(new ConnectionLatency.Reading(null, null));
    diagnostics.forget(PLAYER);
    assertThat(diagnostics.read(PLAYER)).isEmpty();
  }

  private ConnectionTrace start() {
    diagnostics.start(
        new SessionLedger.JoinInput(
            PLAYER,
            "Alice",
            Instant.EPOCH,
            Platform.JAVA,
            "26.3",
            "vanilla",
            null,
            WorldBucket.FRONTIER,
            GameModeBucket.SURVIVAL,
            false,
            null,
            null));
    return requireNonNull(diagnostics.trace(PLAYER));
  }

  private SessionLedger.LedgerEvent.Ended end(EndReason reason) {
    return new SessionLedger.LedgerEvent.Ended(
        UUID.randomUUID(),
        Instant.ofEpochMilli(millis.get()),
        SESSION,
        PLAYER,
        "Alice",
        Instant.EPOCH,
        millis.get(),
        0L,
        reason,
        null,
        null,
        null);
  }
}
