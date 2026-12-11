package com.shepherdjerred.thestorm.friends.domain;

/**
 * {@code plugins/TheStorm/friends.yml}, owned by the repository.
 *
 * @param maxFriends the most friends one player can have
 * @param maxPendingRequests the most unanswered requests one player can have sent, and the most one
 *     player can be waiting to answer
 */
public record FriendsConfig(int maxFriends, int maxPendingRequests) {

  public FriendsConfig {
    if (maxFriends < 1) {
      throw new IllegalArgumentException("maxFriends must be at least 1");
    }
    if (maxPendingRequests < 1) {
      throw new IllegalArgumentException("maxPendingRequests must be at least 1");
    }
  }
}
