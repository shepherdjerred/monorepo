package com.shepherdjerred.thestorm.friends.domain;

import java.time.Instant;
import java.util.UUID;

/** {@code sender} asked {@code recipient} to be friends at {@code sentAt}. */
public record FriendRequest(UUID sender, UUID recipient, Instant sentAt, String consent) {
  public FriendRequest(UUID sender, UUID recipient, Instant sentAt) {
    this(sender, recipient, sentAt, "");
  }

  public FriendRequest {
    if (sender.equals(recipient)) {
      throw new IllegalArgumentException("a player cannot ask themselves");
    }
  }
}
