package com.shepherdjerred.thestorm.essentials.testing;

import com.shepherdjerred.thestorm.core.players.Friends;
import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/** The friends port with friendships and {@code /friend settings tpa} set directly by the test. */
public final class FakeFriends implements Friends {

  private final Set<Set<UUID>> pairs = new HashSet<>();
  private final Set<UUID> autoAccepting = new HashSet<>();

  /** Makes {@code a} and {@code b} friends. */
  public FakeFriends befriend(UUID a, UUID b) {
    pairs.add(Set.of(a, b));
    return this;
  }

  /** Ends the friendship of {@code a} and {@code b}. */
  public FakeFriends unfriend(UUID a, UUID b) {
    pairs.remove(Set.of(a, b));
    return this;
  }

  /** Turns friend teleport auto-accept on for {@code player}. */
  public FakeFriends autoAccept(UUID player) {
    autoAccepting.add(player);
    return this;
  }

  @Override
  public boolean areFriends(UUID a, UUID b) {
    return !a.equals(b) && pairs.contains(Set.of(a, b));
  }

  @Override
  public Set<UUID> friendsOf(UUID player) {
    return pairs.stream()
        .filter(pair -> pair.contains(player))
        .flatMap(Set::stream)
        .filter(other -> !other.equals(player))
        .collect(Collectors.toUnmodifiableSet());
  }

  @Override
  public boolean autoAcceptsTeleportFrom(UUID target, UUID requester) {
    return areFriends(target, requester) && autoAccepting.contains(target);
  }

  @Override
  public Optional<String> knownName(UUID player) {
    return Optional.empty();
  }
}
