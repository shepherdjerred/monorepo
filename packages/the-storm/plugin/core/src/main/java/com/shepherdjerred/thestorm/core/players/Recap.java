package com.shepherdjerred.thestorm.core.players;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * Committed gameplay changes only. Producers send identifiers, never hidden names or coordinates.
 */
public interface Recap {
  interface Pending {
    boolean requested(UUID sender, UUID recipient);
  }

  /** Recheck group eligibility on delivery. A changed role may invalidate an old audience. */
  interface Audience {
    boolean eligible(UUID player, UUID town, boolean managersOnly, Optional<UUID> nation);
  }

  record LockBatch(int count, Optional<Instant> until) {}

  record LockUpdate(UUID owner, UUID player, String action, LockBatch batch) {}

  void lock(LockUpdate update);

  void friendship(UUID actor, UUID other, boolean request);

  void town(TownUpdate update);

  record Change(UUID actor, UUID target, String action, Optional<Instant> expires) {}

  record Nation(UUID id, String name, String townName, boolean invitation) {}

  record TownUpdate(
      UUID town, Change change, java.util.Set<UUID> audience, Optional<Nation> nation) {
    public TownUpdate(UUID town, Change change, java.util.Set<UUID> audience) {
      this(town, change, audience, Optional.empty());
    }

    public TownUpdate {
      audience = java.util.Set.copyOf(audience);
    }
  }
}
