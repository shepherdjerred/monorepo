package com.shepherdjerred.thestorm.friends.domain;

import java.time.Instant;

/** Two players who are friends, and since when. */
public record Friendship(FriendPair pair, Instant since, String lowConsent, String highConsent) {
  public Friendship(FriendPair pair, Instant since) {
    this(pair, since, "", "");
  }
}
