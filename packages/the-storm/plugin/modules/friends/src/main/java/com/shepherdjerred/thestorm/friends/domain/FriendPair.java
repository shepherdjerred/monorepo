package com.shepherdjerred.thestorm.friends.domain;

import java.util.UUID;

/**
 * Two different players, in a fixed order (the lower id as text first) so one friendship has one
 * key wherever it is stored.
 */
public record FriendPair(UUID low, UUID high) {

  public FriendPair {
    if (low.toString().compareTo(high.toString()) >= 0) {
      throw new IllegalArgumentException("a pair is two different players, lower id first");
    }
  }

  /** The pair of {@code a} and {@code b}, in either order. */
  public static FriendPair of(UUID a, UUID b) {
    return a.toString().compareTo(b.toString()) < 0 ? new FriendPair(a, b) : new FriendPair(b, a);
  }

  public boolean contains(UUID player) {
    return low.equals(player) || high.equals(player);
  }

  /** The member of this pair who is not {@code player}. */
  public UUID other(UUID player) {
    if (low.equals(player)) {
      return high;
    }
    if (high.equals(player)) {
      return low;
    }
    throw new IllegalArgumentException(player + " is not in " + this);
  }
}
