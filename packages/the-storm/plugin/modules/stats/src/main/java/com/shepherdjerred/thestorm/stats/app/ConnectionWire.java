package com.shepherdjerred.thestorm.stats.app;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.util.List;
import org.jspecify.annotations.Nullable;

/** Timeout report format in the shared storm-stats contract. */
public final class ConnectionWire {
  public static final int MAX_SAMPLES = 90;
  public static final String TYPE = "connection_diagnostic";

  private ConnectionWire() {}

  public record Keepalives(
      int keepalivesSent, int replies, @Nullable Long lastRttMs, @Nullable Long oldestPendingMs) {}

  /** Byte counts refer to uncompressed game packet payloads. */
  public record Traffic(int chunksSent, long outboundBytes, long inboundBytes) {}

  public record Sample(
      int ageSeconds, @JsonUnwrapped Keepalives keepalives, @JsonUnwrapped Traffic traffic) {}

  public record Session(String sessionId, String playerUuid, String playerName) {}

  public record Report(@JsonUnwrapped Session session, String reason, List<Sample> samples) {
    public Report {
      samples = List.copyOf(samples);
    }
  }

  public record Event(String type, String eventId, String occurredAt, @JsonUnwrapped Report report)
      implements StatsWire.ExtensionEvent {}
}
