package com.shepherdjerred.thestorm.stats.app;

import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/**
 * Port to the Mojang session server for learning the skin of a player who is not online. Never
 * called from the main thread; an unexpected failure completes the future exceptionally.
 */
public interface SkinProfileResolver {

  CompletableFuture<Lookup> lookup(UUID player);

  /** The session server's answer for one player. */
  sealed interface Lookup {

    /** The profile exists; {@code textureHash} is null when it has no custom skin. */
    record Found(@Nullable String textureHash) implements Lookup {}

    /** No usable profile: unknown account (Bedrock, deleted) or another client error. */
    record Unresolvable(int status) implements Lookup {}

    /** HTTP 429: the session server asks us to slow down. */
    record RateLimited() implements Lookup {}

    /** HTTP 5xx: the session server is unavailable. */
    record ServerError(int status) implements Lookup {}
  }
}
