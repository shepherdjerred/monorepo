package com.shepherdjerred.thestorm.npcs.domain.movement;

import com.shepherdjerred.thestorm.npcs.domain.geo.Rotation;
import com.shepherdjerred.thestorm.npcs.domain.geo.Vec3;
import java.util.Optional;

/**
 * What the adapter saw this tick.
 *
 * @param tick the server tick
 * @param position the NPC's feet
 * @param facing the NPC's current facing
 * @param travel the observed state of the currently requested walk
 * @param watcher the eyes of the nearest player close enough to look at, if any
 */
public record Observation(
    long tick, Vec3 position, Rotation facing, Travel travel, Optional<Vec3> watcher) {

  public enum Travel {
    PLANNING,
    WALKING,
    STOPPED,
    ARRIVED
  }
}
