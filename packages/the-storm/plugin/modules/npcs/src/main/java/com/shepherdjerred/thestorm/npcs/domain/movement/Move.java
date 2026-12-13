package com.shepherdjerred.thestorm.npcs.domain.movement;

import com.shepherdjerred.thestorm.npcs.domain.geo.Rotation;
import com.shepherdjerred.thestorm.npcs.domain.geo.Vec3;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcPose;

/** What the adapter should do to the NPC's entity this tick. */
public sealed interface Move {

  /** Ask the navigator to walk to a destination. Authored trips may use a wider search. */
  record Navigate(Vec3 destination, boolean authored) implements Move {}

  /** Hold {@code pose} facing {@code facing}, on arriving or setting off. */
  record Settle(Rotation facing, NpcPose pose) implements Move {}

  /** Turn to {@code facing} without moving, such as to look at a nearby player. */
  record Face(Rotation facing) implements Move {}

  /** Stop following the current path. */
  record ReleaseNavigator() implements Move {}
}
