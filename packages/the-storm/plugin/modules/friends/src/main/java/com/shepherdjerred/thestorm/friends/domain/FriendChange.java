package com.shepherdjerred.thestorm.friends.domain;

import java.util.UUID;

/** One accepted change to who is friends with whom. */
public sealed interface FriendChange {

  /** A new pending request. */
  record Requested(FriendRequest request) implements FriendChange {}

  /** A new friendship; any request between the two, in either direction, is answered by it. */
  record Befriended(Friendship friendship) implements FriendChange {}

  /** {@code recipient} turned down {@code sender}'s request. */
  record Declined(UUID sender, UUID recipient) implements FriendChange {}

  /** {@code sender} took back their request to {@code recipient}. */
  record Withdrawn(UUID sender, UUID recipient) implements FriendChange {}

  /** The friendship ended. */
  record Unfriended(FriendPair pair) implements FriendChange {}
}
