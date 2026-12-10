package com.shepherdjerred.thestorm.chat.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.suggestion.Suggestion;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.players.PlayerNameSuggestions;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

/**
 * The order of {@code /msg} completion as the server sends it. A client may re-sort Brigadier
 * suggestions, so the order is asserted on the completer's output, not on what a client shows.
 */
final class RecipientSuggestionsTest {
  private ServerMock server;
  private final HostPresence hosts = new HostPresence();

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private static final class FriendsOf implements Friends {
    private final Set<UUID> friends;

    FriendsOf(UUID... friends) {
      this.friends = Set.of(friends);
    }

    @Override
    public boolean areFriends(UUID a, UUID b) {
      return friends.contains(a) || friends.contains(b);
    }

    @Override
    public Set<UUID> friendsOf(UUID player) {
      return friends;
    }

    @Override
    public boolean autoAcceptsTeleportFrom(UUID target, UUID requester) {
      return false;
    }

    @Override
    public Optional<String> knownName(UUID player) {
      return Optional.empty();
    }
  }

  private java.util.List<String> complete(
      RecipientSuggestions suggestions, org.bukkit.entity.Player viewer, String typed) {
    return suggestions
        .suggest(viewer, new SuggestionsBuilder("/msg " + typed, 5))
        .join()
        .getList()
        .stream()
        .map(Suggestion::getText)
        .toList();
  }

  @Test
  void onlineFriendsComeBeforeOtherPlayersAndOfflineFriendsAreNotOffered() {
    var viewer = server.addPlayer("Viewer");
    var zed = server.addPlayer("zed");
    server.addPlayer("Amy");
    var offlineFriend = UUID.randomUUID();
    var suggestions =
        new RecipientSuggestions(
            server,
            hosts,
            new PlayerNameSuggestions(
                server, Optional.of(new FriendsOf(zed.getUniqueId(), offlineFriend))));

    assertThat(complete(suggestions, viewer, "")).containsExactly("zed", "Amy");
    assertThat(complete(suggestions, viewer, "a")).containsExactly("Amy");
  }

  @Test
  void theVirtualHostFollowsThePlayersAndWithoutFriendsTheListIsStillCompleted() {
    var viewer = server.addPlayer("Viewer");
    server.addPlayer("Mia");
    hosts.activate(
        new HostPresence.Identity(UUID.randomUUID(), "Jerred", Optional.empty(), 20, false));
    var suggestions =
        new RecipientSuggestions(
            server, hosts, new PlayerNameSuggestions(server, Optional.empty()));

    assertThat(complete(suggestions, viewer, "")).containsExactly("Mia", "Jerred");
    assertThat(complete(suggestions, viewer, "j")).containsExactly("Jerred");
  }
}
