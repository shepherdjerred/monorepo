package com.shepherdjerred.thestorm.core.players;

import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Mutual friendships, published by the {@code friends} module. Every read is served from memory and
 * must be made on the main thread. The module can be switched off, so consumers look it up with
 * {@code services().find(Friends.class)} and grant nothing friend-based when it is absent.
 *
 * <p>Friendship is an access hint computed when a check runs, never a stored role: consumers keep
 * their own explicit roles and denies ahead of it and never let friendship grant management powers.
 */
public interface Friends {

  /** Whether {@code a} and {@code b} are friends. A player is never their own friend. */
  boolean areFriends(UUID a, UUID b);

  /** An unmodifiable snapshot of {@code player}'s friends; empty for a player without any. */
  Set<UUID> friendsOf(UUID player);

  /**
   * Whether {@code target} accepts a {@code /tpa} from {@code requester} without being asked: they
   * are friends and {@code target} has turned on friend teleport auto-accept.
   */
  boolean autoAcceptsTeleportFrom(UUID target, UUID requester);

  /**
   * The last name {@code player} was seen with, for a player in any friendship or pending request.
   * Empty for other players and while a name is still being looked up after startup.
   */
  Optional<String> knownName(UUID player);
}
