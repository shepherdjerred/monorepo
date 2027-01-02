package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import net.kyori.adventure.bossbar.BossBar;

/** A step of an event while it runs. Ticks twenty times a second. */
public interface Stage {

  void tick();

  boolean done();

  /** Takes away everything it put into the world. */
  void stop();

  /** What the boss bar shows. */
  Status status();

  /** Whether newcomers are too late to take part. */
  default boolean closed() {
    return false;
  }

  /**
   * What the boss bar says.
   *
   * @param progress 0 to 1
   */
  record Status(String title, double progress, BossBar.Color color) {}
}
