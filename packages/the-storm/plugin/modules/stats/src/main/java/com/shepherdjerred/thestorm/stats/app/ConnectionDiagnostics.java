package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.essentials.app.ConnectionLatency;
import com.shepherdjerred.thestorm.stats.domain.EndReason;
import com.shepherdjerred.thestorm.stats.domain.Platform;
import com.shepherdjerred.thestorm.stats.domain.SessionLedger;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

/** One bounded window per connected Java player. Only timeout evidence reaches the outbox. */
public final class ConnectionDiagnostics implements ConnectionLatency {
  private static final Duration REPORT_LIFETIME = Duration.ofMinutes(15);
  private static final int MAX_RECENT_REPORTS = 512;
  private final InstantSource time;
  private final Map<UUID, ConnectionTrace> live = new ConcurrentHashMap<>();
  private final LinkedHashMap<UUID, Report> recent = new LinkedHashMap<>();
  private volatile boolean supported;

  private record Report(String code, Instant expiresAt) {}

  ConnectionDiagnostics(InstantSource time) {
    this.time = time;
  }

  public @Nullable ConnectionTrace trace(UUID player) {
    return live.get(player);
  }

  @Override
  public synchronized Optional<Reading> read(UUID player) {
    var connection = live.get(player);
    if (connection == null) return Optional.empty();
    var report = recent.get(player);
    var code = report != null && time.instant().isBefore(report.expiresAt()) ? report.code() : null;
    return Optional.of(new Reading(connection.lastReply(), code));
  }

  void start(SessionLedger.JoinInput join) {
    if (join.platform() == Platform.JAVA) {
      live.put(join.playerUuid(), new ConnectionTrace(time));
    }
  }

  void negotiate(StatsTransport transport) {
    if (supported) return;
    var _ =
        transport.supportsConnectionDiagnostics().thenAccept(available -> supported = available);
  }

  synchronized Optional<StatsWrite.OutboxDraft> finish(
      SessionLedger.LedgerEvent.Ended end, Supplier<UUID> ids) {
    var connection = live.remove(end.playerUuid());
    if (connection == null || end.endReason() != EndReason.TIMEOUT || !supported) {
      return Optional.empty();
    }
    var id = ids.get();
    var at = end.occurredAt();
    var session =
        new ConnectionWire.Session(
            end.sessionId().toString(), end.playerUuid().toString(), end.playerName());
    var report =
        new ConnectionWire.Report(
            session, end.endReason().wire(), connection.samples(at.toEpochMilli()));
    var event = new ConnectionWire.Event(ConnectionWire.TYPE, id.toString(), at.toString(), report);
    var code = id.toString().replace("-", "").substring(0, 12).toUpperCase(Locale.ROOT);
    recent.putLast(end.playerUuid(), new Report(code, at.plus(REPORT_LIFETIME)));
    if (recent.size() > MAX_RECENT_REPORTS) recent.pollFirstEntry();
    return Optional.of(new StatsWrite.OutboxDraft.Ready(id, at, event));
  }

  synchronized void forget(UUID player) {
    live.remove(player);
    recent.remove(player);
  }
}
