package com.shepherdjerred.thestorm.core.moderation;

import java.util.concurrent.CompletableFuture;

/**
 * Tells the server owner, outside the game, that staff warned a player. The discord module provides
 * it as a direct message to the owner; while it is absent nobody is told. It is a notification
 * only: nothing reads an alert back, and nothing acts on one automatically.
 */
@FunctionalInterface
public interface StaffWarningAlerts {

  /** Sends {@code alert}. Completes once it is sent, exceptionally when it could not be. */
  CompletableFuture<Void> warned(Alert alert);

  /**
   * One staff warning.
   *
   * @param target the warned player's name
   * @param issuer the staff member's name, or {@code Console}
   * @param reason what the player was warned about
   * @param deliveredNow whether the player was online and shown it at once, or it waits for their
   *     next join
   */
  record Alert(String target, String issuer, String reason, boolean deliveredNow) {}
}
