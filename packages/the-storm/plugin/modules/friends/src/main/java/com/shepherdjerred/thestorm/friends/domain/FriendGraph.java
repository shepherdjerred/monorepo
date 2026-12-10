package com.shepherdjerred.thestorm.friends.domain;

import java.util.Set;
import java.util.UUID;

/** What the friendship rules read: who is friends and who has asked whom. */
public interface FriendGraph {

  boolean areFriends(UUID a, UUID b);

  Set<UUID> friendsOf(UUID player);

  /** Whether {@code sender} has a pending request to {@code recipient}. */
  boolean requested(UUID sender, UUID recipient);

  /** Players with a pending request to {@code player}. */
  Set<UUID> incoming(UUID player);

  /** Players {@code player} has a pending request to. */
  Set<UUID> outgoing(UUID player);
}
