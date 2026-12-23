package com.shepherdjerred.thestorm.towns.domain.town;

import java.time.Instant;
import java.util.UUID;

/**
 * One player's timed right to build on one town's shared claims. A guest may place blocks and break
 * blocks they placed themselves; the town's own blocks, containers, animals, and homes stay the
 * town's. Granted from {@code /town guest}; expires on its own.
 *
 * @param townId the town whose land the guest may build on
 * @param guest the player holding the pass
 * @param grantedBy the member who granted it
 * @param expiresAt when the pass stops working
 */
public record GuestPass(UUID townId, UUID guest, UUID grantedBy, Instant expiresAt) {

  /** Whether the pass is still in force at {@code now}. */
  public boolean active(Instant now) {
    return now.isBefore(expiresAt);
  }
}
