package com.shepherdjerred.thestorm.returning.app;

import com.shepherdjerred.thestorm.returning.domain.LegacyGrant;
import com.shepherdjerred.thestorm.returning.domain.LegacyProfile;
import java.util.Optional;
import java.util.UUID;

/**
 * Whether a player is a legacy (OG) player: on the bundled archive roster, or granted by staff.
 * Every method reads memory only, so it is safe and O(1) on any thread, including the main thread.
 * Other modules find it with {@code context.services().find(LegacyPlayers.class)}.
 */
public interface LegacyPlayers {

  /** Whether {@code player} played The Storm before 2026, by archive or by staff grant. */
  boolean isLegacy(UUID player);

  /** The archived profile of {@code player}; empty for a staff-granted or new player. */
  Optional<LegacyProfile> profile(UUID player);

  /** The staff grant that made {@code player} legacy, if any. */
  Optional<LegacyGrant> grant(UUID player);
}
