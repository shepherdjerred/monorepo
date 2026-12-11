package com.shepherdjerred.thestorm.reset.app;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * An in-memory mirror of the durable reset markers that login threads read without waiting for
 * storage. Paper decides a login when its pre-login handlers return, so the gate must answer
 * synchronously. Every login is refused until {@link PlayerResetService#resume} loads the stored
 * markers, so the first check after startup cannot miss an interrupted reset.
 */
public final class PendingResets {

  /** The login decision for one account. */
  public enum Admission {
    ALLOWED,
    RESETTING,
    UNAVAILABLE
  }

  private final Set<UUID> pending = ConcurrentHashMap.newKeySet();
  private volatile boolean loaded;

  /** Safe to call from any thread. */
  public Admission admit(UUID player) {
    if (!loaded) {
      return Admission.UNAVAILABLE;
    }
    return pending.contains(player) ? Admission.RESETTING : Admission.ALLOWED;
  }

  /** Adds the stored markers and opens login. {@link PlayerResetService#resume} calls this. */
  public void load(Set<UUID> stored) {
    pending.addAll(stored);
    loaded = true;
  }

  /** Marks a reset whose durable marker was written. */
  public void begin(UUID player) {
    pending.add(player);
  }

  /** Clears a reset whose durable marker was removed. */
  public void finish(UUID player) {
    pending.remove(player);
  }
}
