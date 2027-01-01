package com.shepherdjerred.thestorm.core.world;

import java.util.UUID;

/** Whether a pending survival spell or inventory transaction prevents a duel snapshot. */
@FunctionalInterface
public interface DuelReadiness {
  boolean pending(UUID player);
}
