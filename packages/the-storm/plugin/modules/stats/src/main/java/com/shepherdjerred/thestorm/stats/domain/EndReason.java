package com.shepherdjerred.thestorm.stats.domain;

import org.jspecify.annotations.Nullable;

/** Canonical session termination reasons in the ingest-v1 wire contract. */
public enum EndReason {
  DISCONNECT("disconnect"),
  KICK("kick"),
  TIMEOUT("timeout"),
  ERRONEOUS_STATE("erroneous_state"),
  SHUTDOWN("shutdown"),
  INTERRUPTED("interrupted");

  private final String wire;

  EndReason(String wire) {
    this.wire = wire;
  }

  public String wire() {
    return wire;
  }

  /**
   * Why a session ended, from Paper's kick cause (null when no kick event fired) and quit reason.
   * Paper reports a missed keep-alive as a kick with cause {@code TIMEOUT}; that is a timeout.
   */
  public static EndReason ofQuit(@Nullable String kickCause, String quitReason) {
    if (kickCause != null) {
      return kickCause.equals("TIMEOUT") ? TIMEOUT : KICK;
    }
    return switch (quitReason) {
      case "DISCONNECTED" -> DISCONNECT;
      case "KICKED" -> KICK;
      case "TIMED_OUT" -> TIMEOUT;
      case "ERRONEOUS_STATE" -> ERRONEOUS_STATE;
      default -> throw new IllegalArgumentException("Unknown quit reason: " + quitReason);
    };
  }
}
