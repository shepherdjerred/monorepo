package com.shepherdjerred.thestorm.snd.app;

import com.shepherdjerred.thestorm.snd.domain.ability.KitCombat;

/** Actual kit movement rules exposed to controller adapters through rwf's app boundary. */
public final class KitMovement {
  private KitMovement() {}

  public static boolean maySprint(String realKit) {
    return KitCombat.maySprint(realKit);
  }
}
