package com.shepherdjerred.thestorm.essentials.app;

import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/** Latest matched play-phase keepalive on this connection, when packet monitoring is available. */
public interface ConnectionLatency {
  record Reply(long rttMs, long ageMs) {}

  record Reading(@Nullable Reply lastReply, @Nullable String recentReport) {}

  Optional<Reading> read(UUID player);
}
