package com.shepherdjerred.thestorm.core.players;

import com.shepherdjerred.thestorm.core.module.Services;
import java.util.UUID;

/**
 * Whether a player currently holds an active chat mute. The chat module owns mutes and provides
 * this so voice chat and other modules can enforce active mutes from any thread without touching
 * storage.
 */
@FunctionalInterface
public interface MuteLookup {

  /** Whether {@code player} is currently muted. Thread-safe. */
  boolean isMuted(UUID player);

  /**
   * The chat module's lookup, resolved lazily so modules do not depend on chat being enabled. With
   * chat switched off nobody is muted.
   */
  static MuteLookup from(Services services) {
    return player ->
        services.find(MuteLookup.class).map(lookup -> lookup.isMuted(player)).orElse(false);
  }
}
