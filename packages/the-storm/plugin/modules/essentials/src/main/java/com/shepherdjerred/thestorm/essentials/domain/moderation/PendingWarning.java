package com.shepherdjerred.thestorm.essentials.domain.moderation;

import java.time.Instant;

/**
 * A warning claimed for showing to its player.
 *
 * @param id the warning's audit log id
 * @param actor who issued it
 * @param reason what the player is warned about
 * @param at when it was issued
 */
public record PendingWarning(long id, Actor actor, String reason, Instant at) {

  public PendingWarning {
    if (reason.isBlank()) {
      throw new IllegalArgumentException("a warning needs a reason");
    }
  }
}
