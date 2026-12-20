package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.map.MapRotation;
import com.shepherdjerred.thestorm.snd.domain.match.Phase;
import org.jspecify.annotations.Nullable;

/** The map a Search and Destroy match is holding, and the one it is still loading. */
final class HeldMaps {

  private HeldMaps() {}

  record Held(@Nullable MapWorld map, @Nullable MapWorld preparing) {}

  /** An empty lobby, and whether this match has already loaded the map it will play. */
  record Idle(Phase phase, int humans, boolean showcase, boolean mapReady) {}

  /**
   * Lets the last played map go once an empty lobby is waiting and this match has not loaded a map.
   * A map this match has already loaded stays, as does one the next vote is still loading, one
   * still on the visit ballot, and the only playable map, which is repaired before the lobby opens.
   */
  static @Nullable MapWorld releaseIdle(
      MapRotation<MapWorld> rotation, @Nullable MapWorld current, Idle idle) {
    if (!(idle.phase() instanceof Phase.Lobby)
        || idle.humans() != 0
        || idle.showcase()
        || idle.mapReady()
        || rotation.playable().size() <= 1) {
      return current;
    }
    var played = current;
    rotation.releasePlayed();
    if (played != null && rotation.active().isEmpty()) {
      return null;
    }
    return current;
  }

  /** The chosen map is the one the match runs on now; the one played before is let go. */
  static Held play(MapRotation<MapWorld> rotation, String mapId, @Nullable MapWorld preparing) {
    var map = rotation.byId(mapId).orElseThrow();
    rotation.play(map);
    return new Held(map, preparing == map ? null : preparing);
  }
}
