package com.shepherdjerred.thestorm.essentials.domain.moderation;

import java.time.Instant;
import java.util.Optional;

/**
 * An audit entry as staff read it back, with whether a warning has reached its player.
 *
 * @param entry the audit entry
 * @param deliveredAt when a warning was shown to its player; empty while it waits for them to join,
 *     and always empty for other actions
 */
public record LoggedEntry(AuditEntry entry, Optional<Instant> deliveredAt) {

  public LoggedEntry {
    if (deliveredAt.isPresent() && entry.action() != ModerationAction.WARN) {
      throw new IllegalArgumentException("only warnings are delivered");
    }
  }
}
