package com.shepherdjerred.thestorm.world.app;

/**
 * The survival level the governor is applying. Read on the main thread. Absent when the world
 * module is not running; a disabled flag still reports the restored ceiling.
 */
public interface SimulationState {

  SimulationSnapshot current();

  /** One applied level: simulation distance and the per-player monster and animal caps. */
  record SimulationSnapshot(int level, int simulationDistance, int monsterCap, int animalCap) {}
}
