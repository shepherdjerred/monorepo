package com.shepherdjerred.thestorm.core.hud;

import java.util.UUID;

/**
 * A game that draws its own tab list header and footer for the players inside it. The general tab
 * list leaves those players alone until the game lets them go. Main thread only.
 */
@FunctionalInterface
public interface TabFrameOwner {

  /** Whether {@code player}'s header and footer are the game's to draw now. */
  boolean owns(UUID player);
}
