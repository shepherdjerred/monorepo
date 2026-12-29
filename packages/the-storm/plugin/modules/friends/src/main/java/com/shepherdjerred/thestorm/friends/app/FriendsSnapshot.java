package com.shepherdjerred.thestorm.friends.app;

import com.shepherdjerred.thestorm.friends.domain.FriendRequest;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import com.shepherdjerred.thestorm.friends.domain.Friendship;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Everything stored about friends, as loaded at startup or after a failed save. */
public record FriendsSnapshot(
    List<Friendship> friendships,
    List<FriendRequest> requests,
    Map<UUID, FriendSettings> settings,
    List<Suggestion> suggestions) {

  public FriendsSnapshot(
      List<Friendship> friendships,
      List<FriendRequest> requests,
      Map<UUID, FriendSettings> settings) {
    this(friendships, requests, settings, List.of());
  }

  public FriendsSnapshot {
    friendships = List.copyOf(friendships);
    requests = List.copyOf(requests);
    settings = Map.copyOf(settings);
    suggestions = List.copyOf(suggestions);
  }
}
