package com.shepherdjerred.thestorm.core.players;

import java.util.UUID;

/** The equipped title's MiniMessage prefix, or empty when the player has cleared their title. */
@FunctionalInterface
public interface TabTitle {
  String prefix(UUID player);
}
