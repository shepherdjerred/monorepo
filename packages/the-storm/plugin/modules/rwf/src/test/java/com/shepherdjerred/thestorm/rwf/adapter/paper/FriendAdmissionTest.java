package com.shepherdjerred.thestorm.rwf.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.rwf.RwfHarness;
import com.shepherdjerred.thestorm.rwf.app.MatchNotification;
import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchEvent;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Joining a match records who the player is friends with, so the teams can be dealt together. */
final class FriendAdmissionTest {

  @TempDir Path directory;
  private @Nullable RwfHarness running;

  @AfterEach
  void stop() {
    if (running != null) running.close();
  }

  private RwfHarness start() {
    var harness = RwfHarness.start(directory);
    running = harness;
    return harness;
  }

  private static Friends friendsOf(UUID player, UUID friend) {
    return new Friends() {
      @Override
      public boolean areFriends(UUID a, UUID b) {
        return a.equals(player) && b.equals(friend);
      }

      @Override
      public Set<UUID> friendsOf(UUID who) {
        return who.equals(player) ? Set.of(friend) : Set.of();
      }

      @Override
      public boolean autoAcceptsTeleportFrom(UUID target, UUID requester) {
        return false;
      }

      @Override
      public Optional<String> knownName(UUID who) {
        return Optional.empty();
      }
    };
  }

  private static List<MatchEvent.Join> joins(List<MatchNotification> seen) {
    return seen.stream()
        .map(MatchNotification::event)
        .filter(MatchEvent.Join.class::isInstance)
        .map(MatchEvent.Join.class::cast)
        .toList();
  }

  @Test
  void aJoinCarriesTheFriendsOfThePlayerWhoJoined() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    var bob = harness.loadedPlayer("Bob");
    harness.services.provide(Friends.class, friendsOf(alice.getUniqueId(), bob.getUniqueId()));
    var seen = new ArrayList<MatchNotification>();
    var subscription = harness.events().subscribe(seen::add);

    harness.enter(alice);

    assertThat(joins(seen))
        .singleElement()
        .satisfies(join ->
            assertThat(join.friends()).containsExactly(new CombatantId.Human(bob.getUniqueId())));
    subscription.close();
  }

  @Test
  void aJoinRecordsNoFriendsWhileTheFriendsModuleIsOff() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    var seen = new ArrayList<MatchNotification>();
    var subscription = harness.events().subscribe(seen::add);

    harness.enter(alice);

    assertThat(joins(seen)).singleElement().satisfies(join -> assertThat(join.friends()).isEmpty());
    subscription.close();
  }
}
