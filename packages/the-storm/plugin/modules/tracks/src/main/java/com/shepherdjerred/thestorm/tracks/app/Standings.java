package com.shepherdjerred.thestorm.tracks.app;

import com.shepherdjerred.thestorm.tracks.domain.purchase.TrackStanding;
import java.util.List;
import java.util.Optional;

/**
 * Where a player stands in every track, and what they can spend, as the {@code /perks} menu shows
 * it.
 *
 * @param tracks one standing per track, in {@link Track} order
 * @param crystals the crystals the player holds
 */
public record Standings(List<TrackStanding> tracks, long crystals) {

  public Standings {
    tracks = List.copyOf(tracks);
  }

  /** {@code track}'s standing. */
  public TrackStanding of(Track track) {
    return find(track)
        .orElseThrow(() -> new IllegalStateException("no standing for " + track.id()));
  }

  private Optional<TrackStanding> find(Track track) {
    return tracks.stream().filter(standing -> standing.track() == track).findFirst();
  }
}
