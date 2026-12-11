package com.shepherdjerred.thestorm.npcs.domain.npc;

import java.util.HashMap;
import java.util.Map;

/**
 * Decides when a mounted NPC gets its mount back. A rider found without its mount keeps going on
 * foot for the rest of that world day and remounts from the next dawn.
 */
public final class MountWatch {

  private final Map<String, Long> dismountedOn = new HashMap<>();

  /** Records the day when the rider lost its mount, before any periodic checks at dawn. */
  public void dismounted(String npc, long worldDay) {
    dismountedOn.putIfAbsent(npc, worldDay);
  }

  /**
   * Records whether {@code npc} rides its mount on {@code worldDay}, and returns {@code true} once
   * it has been without one since an earlier day.
   */
  public boolean shouldRemount(String npc, boolean mounted, long worldDay) {
    if (mounted) {
      dismountedOn.remove(npc);
      return false;
    }
    var since = dismountedOn.putIfAbsent(npc, worldDay);
    if (since != null && worldDay > since) {
      dismountedOn.remove(npc);
      return true;
    }
    return false;
  }

  /** Drops what is known about {@code npc}, such as when it dies or leaves the content. */
  public void forget(String npc) {
    dismountedOn.remove(npc);
  }
}
