package com.shepherdjerred.thestorm.friends.app;

import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendGraph;
import com.shepherdjerred.thestorm.friends.domain.FriendRequest;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import com.shepherdjerred.thestorm.friends.domain.Friendship;
import java.time.Instant;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Every committed friendship, pending request and setting, held in memory by {@link FriendService}.
 * It is also the {@link Friends} port other modules read. Main thread only.
 */
public final class FriendBook implements FriendGraph, Friends {

  private final Map<UUID, Map<UUID, Instant>> friends = new HashMap<>();

  /** Pending requests by recipient, then sender. */
  private final Map<UUID, Map<UUID, FriendRequest>> incoming = new HashMap<>();

  /** Pending requests by sender, then recipient. */
  private final Map<UUID, Map<UUID, FriendRequest>> outgoing = new HashMap<>();

  private final Map<UUID, FriendSettings> settings = new HashMap<>();
  private final Map<UUID, String> names = new HashMap<>();
  private final Map<UUID, Map<UUID, Suggestion>> suggestions = new HashMap<>();

  /** Replaces everything but the known names with {@code snapshot}. */
  public void reload(FriendsSnapshot snapshot) {
    friends.clear();
    incoming.clear();
    outgoing.clear();
    settings.clear();
    suggestions.clear();
    snapshot.suggestions().forEach(this::remember);
    snapshot.friendships().forEach(this::befriend);
    snapshot.requests().forEach(this::request);
    settings.putAll(snapshot.settings());
  }

  /** Applies a change the rules accepted. */
  public void apply(FriendChange change) {
    switch (change) {
      case FriendChange.Requested(var request) -> request(request);
      case FriendChange.Befriended(var friendship) -> {
        var pair = friendship.pair();
        unrequest(pair.low(), pair.high());
        unrequest(pair.high(), pair.low());
        befriend(friendship);
      }
      case FriendChange.Declined(var sender, var recipient) -> {
        unrequest(sender, recipient);
        remember(Suggestion.declined(sender, recipient));
      }
      case FriendChange.Withdrawn(var sender, var recipient) -> unrequest(sender, recipient);
      case FriendChange.Unfriended(var pair) -> {
        unlink(pair.low(), pair.high());
        unlink(pair.high(), pair.low());
      }
    }
  }

  @Override
  public boolean areFriends(UUID a, UUID b) {
    return friends.getOrDefault(a, Map.of()).containsKey(b);
  }

  @Override
  public Set<UUID> friendsOf(UUID player) {
    return Set.copyOf(friends.getOrDefault(player, Map.of()).keySet());
  }

  /** When {@code a} and {@code b} became friends. */
  public Optional<Instant> friendsSince(UUID a, UUID b) {
    return Optional.ofNullable(friends.getOrDefault(a, Map.of()).get(b));
  }

  @Override
  public boolean requested(UUID sender, UUID recipient) {
    return incoming.getOrDefault(recipient, Map.of()).containsKey(sender);
  }

  public Optional<FriendRequest> request(UUID sender, UUID recipient) {
    return Optional.ofNullable(incoming.getOrDefault(recipient, Map.of()).get(sender));
  }

  @Override
  public Set<UUID> incoming(UUID player) {
    return Set.copyOf(incoming.getOrDefault(player, Map.of()).keySet());
  }

  @Override
  public Set<UUID> outgoing(UUID player) {
    return Set.copyOf(outgoing.getOrDefault(player, Map.of()).keySet());
  }

  /** Requests waiting for {@code player} to answer, oldest first. */
  public List<FriendRequest> incomingRequests(UUID player) {
    return incoming.getOrDefault(player, Map.of()).values().stream()
        .sorted(Comparator.comparing(FriendRequest::sentAt))
        .toList();
  }

  /** Requests {@code player} has sent that are still unanswered, oldest first. */
  public List<FriendRequest> outgoingRequests(UUID player) {
    return outgoing.getOrDefault(player, Map.of()).values().stream()
        .sorted(Comparator.comparing(FriendRequest::sentAt))
        .toList();
  }

  public FriendSettings settings(UUID player) {
    return settings.getOrDefault(player, FriendSettings.DEFAULT);
  }

  public Map<UUID, Suggestion> suggestions(UUID player) {
    return Map.copyOf(suggestions.getOrDefault(player, Map.of()));
  }

  void remember(Suggestion tip) {
    suggestions.computeIfAbsent(tip.actor(), ignored -> new HashMap<>()).put(tip.other(), tip);
  }

  public void putSettings(UUID player, FriendSettings next) {
    settings.put(player, next);
  }

  @Override
  public boolean autoAcceptsTeleportFrom(UUID target, UUID requester) {
    return areFriends(target, requester) && settings(target).tpaAuto();
  }

  /** Remembers that {@code player} was last seen as {@code name}. */
  public void rememberName(UUID player, String name) {
    names.put(player, name);
  }

  /** Forgets {@code player}'s name, after their account is reset. */
  public void forgetName(UUID player) {
    names.remove(player);
  }

  @Override
  public Optional<String> knownName(UUID player) {
    return Optional.ofNullable(names.get(player));
  }

  /** Every player in a friendship or pending request, whose names completion and lists need. */
  public Set<UUID> players() {
    var players = new HashSet<UUID>(friends.keySet());
    players.addAll(incoming.keySet());
    players.addAll(outgoing.keySet());
    return players;
  }

  /** The player among {@code candidates} whose known name is {@code name}, ignoring case. */
  public Optional<UUID> named(Set<UUID> candidates, String name) {
    var matches = new LinkedHashMap<UUID, String>();
    for (var candidate : candidates) {
      knownName(candidate)
          .filter(known -> known.equalsIgnoreCase(name))
          .ifPresent(known -> matches.put(candidate, known));
    }
    return matches.size() == 1 ? Optional.of(matches.keySet().iterator().next()) : Optional.empty();
  }

  private void befriend(Friendship friendship) {
    var pair = friendship.pair();
    friends.computeIfAbsent(pair.low(), id -> new HashMap<>()).put(pair.high(), friendship.since());
    friends.computeIfAbsent(pair.high(), id -> new HashMap<>()).put(pair.low(), friendship.since());
  }

  private void request(FriendRequest request) {
    incoming
        .computeIfAbsent(request.recipient(), id -> new HashMap<>())
        .put(request.sender(), request);
    outgoing
        .computeIfAbsent(request.sender(), id -> new HashMap<>())
        .put(request.recipient(), request);
  }

  private void unrequest(UUID sender, UUID recipient) {
    remove(incoming, recipient, sender);
    remove(outgoing, sender, recipient);
  }

  private void unlink(UUID player, UUID friend) {
    remove(friends, player, friend);
  }

  private static <T> void remove(Map<UUID, Map<UUID, T>> index, UUID key, UUID value) {
    var entries = index.get(key);
    if (entries == null) {
      return;
    }
    entries.remove(value);
    if (entries.isEmpty()) {
      index.remove(key);
    }
  }
}
