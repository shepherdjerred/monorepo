package com.shepherdjerred.thestorm.core.players;

import java.util.UUID;

/** Voluntary, completed cooperation. Never report a preview, a failed action or a forced move. */
public interface FriendDiscovery {
  void teleportAccepted(UUID actor, UUID other);

  /** One signal per committed edit, including a whole batch. A bulk tip takes precedence. */
  void shared(UUID actor, UUID other, boolean bulkTipShown);
}
