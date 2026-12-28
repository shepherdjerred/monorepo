package com.shepherdjerred.thestorm.core.players;

import com.shepherdjerred.thestorm.core.module.Services;
import java.util.UUID;

/**
 * Whether a player has ignored another with {@code /ignore}. The chat module owns ignore lists and
 * provides this; teleport requests, payment notices and voice chat read it so an ignored player
 * cannot reach someone through them either. Thread-safe.
 */
public interface IgnoreLookup {

  /**
   * Whether {@code recipient} ignores {@code sender}. Staff are never ignored, so a sender who
   * holds chat's staff permission is never blocked.
   */
  boolean ignores(UUID recipient, UUID sender);

  /**
   * The chat module's lookup, found when it is asked rather than when the caller starts, so a
   * module enabled before chat can use it. Ignore lists exist only while the chat module is
   * enabled; with chat switched off nobody ignores anyone.
   */
  static IgnoreLookup from(Services services) {
    return (recipient, sender) ->
        services
            .find(IgnoreLookup.class)
            .map(lookup -> lookup.ignores(recipient, sender))
            .orElse(false);
  }
}
