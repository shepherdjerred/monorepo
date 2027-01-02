package com.shepherdjerred.thestorm.landmarks.domain.step;

import java.util.Set;

/**
 * One part of an event, done in order. A new kind of step is a new record here, its name in the
 * settings reader and a stage that runs it; nothing else knows the kinds.
 */
public sealed interface Step permits Boss, Climb, Crossing, Dials, Halls, Rooms, Waves, StormBoss {

  /** Names the step in the copy file. */
  String id();

  /** The spots that its building must have. */
  Set<String> spots();
}
