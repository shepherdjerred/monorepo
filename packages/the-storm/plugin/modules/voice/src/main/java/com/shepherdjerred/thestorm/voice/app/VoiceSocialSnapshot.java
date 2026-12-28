package com.shepherdjerred.thestorm.voice.app;

import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;

/**
 * Immutable point-in-time view of online players' friendships, towns, active games and vanish
 * visibility, sampled on the main thread and read lock-free on Simple Voice Chat's audio thread.
 */
public record VoiceSocialSnapshot(
    Map<UUID, Set<UUID>> friendsByPlayer,
    Map<UUID, UUID> townByPlayer,
    Games games,
    Set<UUID> canSeeVanished) {

  /** Active Mob Arena and Search and Destroy participation. */
  public record Games(Map<UUID, String> arenaByPlayer, Set<UUID> sndParticipants) {

    public static final Games EMPTY = new Games(Map.of(), Set.of());

    public Games {
      arenaByPlayer = Map.copyOf(arenaByPlayer);
      sndParticipants = Set.copyOf(sndParticipants);
    }

    public boolean sameGame(UUID a, UUID b) {
      var arenaA = arenaByPlayer.get(a);
      if (arenaA != null && Objects.equals(arenaA, arenaByPlayer.get(b))) {
        return true;
      }
      return sndParticipants.contains(a) && sndParticipants.contains(b);
    }
  }

  public static final VoiceSocialSnapshot EMPTY =
      new VoiceSocialSnapshot(Map.of(), Map.of(), Games.EMPTY, Set.of());

  public VoiceSocialSnapshot {
    friendsByPlayer = Map.copyOf(friendsByPlayer);
    townByPlayer = Map.copyOf(townByPlayer);
    canSeeVanished = Set.copyOf(canSeeVanished);
  }

  public boolean areFriends(UUID a, UUID b) {
    if (a.equals(b)) {
      return false;
    }
    var friends = friendsByPlayer.get(a);
    return friends != null && friends.contains(b);
  }

  public boolean sameTown(UUID a, UUID b) {
    var townA = townByPlayer.get(a);
    return townA != null && Objects.equals(townA, townByPlayer.get(b));
  }

  public boolean sameGame(UUID a, UUID b) {
    return games.sameGame(a, b);
  }

  public boolean canSeeVanished(UUID viewer) {
    return canSeeVanished.contains(viewer);
  }
}
