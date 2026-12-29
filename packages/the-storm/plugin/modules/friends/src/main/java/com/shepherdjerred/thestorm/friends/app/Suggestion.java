package com.shepherdjerred.thestorm.friends.app;

import java.time.Instant;
import java.util.UUID;

/** The cooldown and dismissal survive restart. Cooperation events themselves stay ephemeral. */
public record Suggestion(UUID actor, UUID other, Instant shown, boolean dismissed) {
  public static Suggestion declined(UUID sender, UUID recipient) {
    return new Suggestion(sender, recipient, Instant.EPOCH, true);
  }
}
