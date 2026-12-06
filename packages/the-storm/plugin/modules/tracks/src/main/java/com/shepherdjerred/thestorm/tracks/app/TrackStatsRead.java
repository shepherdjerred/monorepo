package com.shepherdjerred.thestorm.tracks.app;

import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** Read-only progression track statistics backed by storage for cross-module readers. */
public interface TrackStatsRead {

  /** Owned track levels and primary track for {@code player}. */
  CompletableFuture<PlayerTrackSummary> playerSummary(UUID player);

  /** Every player with a stored tracks profile row. */
  CompletableFuture<Set<UUID>> knownPlayers();

  /**
   * Snapshot of a player's progression tracks.
   *
   * @param levels track id to level (1 to 5) for each owned track
   * @param primaryTrack track id with position 0 (or lowest position with level &gt; 0), or {@code
   *     null} if the player owns no tracks
   */
  record PlayerTrackSummary(Map<String, Integer> levels, @Nullable String primaryTrack) {

    public static final PlayerTrackSummary EMPTY = new PlayerTrackSummary(Map.of(), null);

    public PlayerTrackSummary {
      levels = Map.copyOf(levels);
    }
  }
}
