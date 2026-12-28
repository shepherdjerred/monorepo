package com.shepherdjerred.thestorm.voice.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.jspecify.annotations.Nullable;

/**
 * Tracks active Simple Voice Chat sessions and estimates speaking duration from microphone-packet
 * timestamps without ever inspecting or storing audio bytes. Thread-safe.
 */
public final class VoiceSessionTracker {

  /** Maximum silence gap coalesced into the same utterance burst. */
  static final Duration SPEECH_GAP = Duration.ofSeconds(2);

  /** Baseline credit for the first non-empty microphone packet starting a new burst. */
  static final long BURST_BASE_MS = 200L;

  private final Map<UUID, Session> active = new ConcurrentHashMap<>();

  /** Bounded totals emitted when a voice session closes. */
  public record SessionSummary(
      long connectedSeconds, boolean spoke, long speakingSeconds, boolean usedGroup) {}

  private static final class Session {
    private final Instant connectedAt;
    private boolean spoke;
    private long speakingMillis;
    private @Nullable Instant lastSpeechAt;
    private boolean usedGroup;

    private Session(Instant connectedAt) {
      this.connectedAt = connectedAt;
    }

    private synchronized boolean recordSpeech(Instant now) {
      var firstTime = !spoke;
      spoke = true;
      if (lastSpeechAt == null) {
        speakingMillis += BURST_BASE_MS;
      } else {
        var gapMs = Math.max(0L, Duration.between(lastSpeechAt, now).toMillis());
        if (gapMs <= SPEECH_GAP.toMillis()) {
          speakingMillis += gapMs;
        } else {
          speakingMillis += BURST_BASE_MS;
        }
      }
      lastSpeechAt = now;
      return firstTime;
    }

    private synchronized void markGroupUsed() {
      usedGroup = true;
    }

    private synchronized SessionSummary finish(Instant now) {
      var connectedSeconds = Math.max(0L, Duration.between(connectedAt, now).toSeconds());
      var speakingSeconds = speakingMillis / 1000L;
      if (spoke && speakingSeconds == 0L && speakingMillis > 0L) {
        speakingSeconds = 1L;
      }
      return new SessionSummary(connectedSeconds, spoke, speakingSeconds, usedGroup);
    }
  }

  /** Starts tracking {@code player}'s voice session. Returns true when a new session opened. */
  public boolean onConnected(UUID player, Instant now) {
    return active.putIfAbsent(player, new Session(now)) == null;
  }

  /**
   * Records a non-empty allowed microphone packet. Returns true only on the first speech packet of
   * the player's current voice session.
   */
  public boolean onSpoke(UUID player, Instant now) {
    var session = active.computeIfAbsent(player, ignored -> new Session(now));
    return session.recordSpeech(now);
  }

  /** Marks that {@code player} created or joined a voice group during their active session. */
  public void onGroupUsed(UUID player) {
    var session = active.get(player);
    if (session != null) {
      session.markGroupUsed();
    }
  }

  /** Closes {@code player}'s active voice session, if present. */
  public Optional<SessionSummary> onDisconnected(UUID player, Instant now) {
    var session = active.remove(player);
    return session == null ? Optional.empty() : Optional.of(session.finish(now));
  }

  /** Closes every open voice session (for plugin shutdown). */
  public Map<UUID, SessionSummary> closeAll(Instant now) {
    var summaries = new HashMap<UUID, SessionSummary>();
    for (var player : List.copyOf(active.keySet())) {
      var session = active.remove(player);
      if (session != null) {
        summaries.put(player, session.finish(now));
      }
    }
    return Map.copyOf(summaries);
  }

  /** Current number of active voice sessions. */
  public int connectedCount() {
    return active.size();
  }
}
