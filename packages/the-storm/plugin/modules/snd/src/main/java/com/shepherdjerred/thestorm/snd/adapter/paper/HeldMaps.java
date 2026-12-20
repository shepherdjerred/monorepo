package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.map.MapRotation;
import org.jspecify.annotations.Nullable;

/** The map a Search and Destroy match is holding, and the one it is still loading. */
final class HeldMaps {

  private HeldMaps() {}

  record Held(@Nullable MapWorld map, @Nullable MapWorld preparing) {}

  /**
   * Lets the last played map go once the lobby is empty. A map the next vote is already loading, or
   * one still on the visit ballot, stays.
   */
  static @Nullable MapWorld releaseIdle(
      MapRotation<MapWorld> rotation, @Nullable MapWorld current) {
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
