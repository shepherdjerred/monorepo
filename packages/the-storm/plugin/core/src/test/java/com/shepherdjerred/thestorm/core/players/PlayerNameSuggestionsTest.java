package com.shepherdjerred.thestorm.core.players;

import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.suggestion.Suggestion;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class PlayerNameSuggestionsTest {

  private ServerMock server;
  private final FakeFriends friends = new FakeFriends();

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void offlineFriendSuggestionsRequireTheCurrentNameOwnerToMatchTheFriendId() {
    var viewer = server.addPlayer("Viewer");
    var formerOwner = UUID.randomUUID();
    var currentOwner = UUID.randomUUID();
    friends.befriend(viewer.getUniqueId(), formerOwner);
    friends.names.put(formerOwner, "Bea");
    var directory = new Directory();
    directory.names.put("Bea", new KnownPlayer(currentOwner, "Bea", java.time.Instant.EPOCH));
    var suggestions =
        new PlayerNameSuggestions(server, Optional.of(friends), Optional.of(directory));
    assertThat(
            suggestions
                .suggest(
                    viewer,
                    new SuggestionsBuilder("", 0),
                    PlayerNameSuggestions.Scope.ONLINE_AND_OFFLINE_FRIENDS)
                .join()
                .getList())
        .isEmpty();
    directory.names.put("Bea", new KnownPlayer(formerOwner, "Bea", java.time.Instant.EPOCH));
    assertThat(
            suggestions
                .suggest(
                    viewer,
                    new SuggestionsBuilder("", 0),
                    PlayerNameSuggestions.Scope.ONLINE_AND_OFFLINE_FRIENDS)
                .join()
                .getList())
        .extracting(Suggestion::getText)
        .containsExactly("Bea");
  }

  private static final class Directory implements PlayerDirectory {
    private final Map<String, KnownPlayer> names = new HashMap<>();

    @Override
    public java.util.concurrent.CompletableFuture<Optional<KnownPlayer>> byName(String name) {
      return java.util.concurrent.CompletableFuture.completedFuture(
          Optional.ofNullable(names.get(name)));
    }

    @Override
    public java.util.concurrent.CompletableFuture<Optional<KnownPlayer>> byId(UUID id) {
      return java.util.concurrent.CompletableFuture.completedFuture(
          names.values().stream().filter(player -> player.uuid().equals(id)).findFirst());
    }
  }

  @Test
  void friendsComeBeforeOtherPlayersAndOnlineFriendsComeFirst() {
    var viewer = server.addPlayer("Viewer");
    var zed = server.addPlayer("zed");
    server.addPlayer("Amy");
    var mia = server.addPlayer("Mia");
    var offline = UUID.randomUUID();
    friends.befriend(viewer.getUniqueId(), zed.getUniqueId());
    friends.befriend(viewer.getUniqueId(), mia.getUniqueId());
    friends.befriend(viewer.getUniqueId(), offline);
    friends.names.put(offline, "Bea");
    var suggestions = new PlayerNameSuggestions(server, Optional.of(friends));

    assertThat(suggestions.names(viewer, "", PlayerNameSuggestions.Scope.ONLINE))
        .containsExactly("Mia", "zed", "Amy");
    assertThat(
            suggestions.names(viewer, "", PlayerNameSuggestions.Scope.ONLINE_AND_OFFLINE_FRIENDS))
        .containsExactly("Mia", "zed", "Bea", "Amy");
    assertThat(
            suggestions.names(viewer, "B", PlayerNameSuggestions.Scope.ONLINE_AND_OFFLINE_FRIENDS))
        .containsExactly("Bea");
  }

  @Test
  void brigadierSuggestionsKeepTheOrderAndMarkFriends() {
    var viewer = server.addPlayer("Viewer");
    var zed = server.addPlayer("Zed");
    server.addPlayer("Zara");
    friends.befriend(viewer.getUniqueId(), zed.getUniqueId());
    var suggestions = new PlayerNameSuggestions(server, Optional.of(friends));

    var built =
        suggestions
            .suggest(
                viewer,
                new SuggestionsBuilder("mail send z", 10),
                PlayerNameSuggestions.Scope.ONLINE)
            .join();

    assertThat(built.getList()).extracting(Suggestion::getText).containsExactly("Zed", "Zara");
    assertThat(built.getList().getFirst().getTooltip()).isNotNull();
    assertThat(built.getList().get(1).getTooltip()).isNull();
    assertThat(built.getRange().getStart()).isEqualTo(10);
  }

  @Test
  void vanishedPlayersAreHiddenFromViewersWhoCannotSeeThem() {
    var viewer = server.addPlayer("Viewer");
    var staff = server.addPlayer("Staff");
    var hiddenFriend = server.addPlayer("Hidden");
    PlayerVisibility.set(staff, true);
    PlayerVisibility.set(hiddenFriend, true);
    friends.befriend(viewer.getUniqueId(), hiddenFriend.getUniqueId());
    friends.names.put(hiddenFriend.getUniqueId(), "Hidden");
    var suggestions = new PlayerNameSuggestions(server, Optional.of(friends));

    assertThat(suggestions.names(viewer, "", PlayerNameSuggestions.Scope.ONLINE)).isEmpty();
    assertThat(
            suggestions.names(viewer, "", PlayerNameSuggestions.Scope.ONLINE_AND_OFFLINE_FRIENDS))
        .as("a hidden friend is suggested only as an offline friend")
        .containsExactly("Hidden");

    var seer = server.addPlayer("Seer");
    seer.addAttachment(MockBukkit.createMockPlugin(), PlayerVisibility.SEE, true);
    assertThat(suggestions.names(seer, "", PlayerNameSuggestions.Scope.ONLINE))
        .containsExactly("Hidden", "Staff", "Viewer");
    PlayerVisibility.restore(staff.getUniqueId(), false);
    PlayerVisibility.restore(hiddenFriend.getUniqueId(), false);
  }

  @Test
  void withoutTheFriendsModuleEveryVisiblePlayerIsListedAlphabetically() {
    var viewer = server.addPlayer("Viewer");
    server.addPlayer("bob");
    server.addPlayer("Alice");
    var suggestions = new PlayerNameSuggestions(server, Optional.empty());

    assertThat(
            suggestions.names(viewer, "", PlayerNameSuggestions.Scope.ONLINE_AND_OFFLINE_FRIENDS))
        .containsExactly("Alice", "bob");
    assertThat(suggestions.names(server.getConsoleSender(), "", PlayerNameSuggestions.Scope.ONLINE))
        .containsExactly("Alice", "bob", "Viewer");
  }

  private static final class FakeFriends implements Friends {
    final Map<UUID, Set<UUID>> friends = new HashMap<>();
    final Map<UUID, String> names = new HashMap<>();

    void befriend(UUID a, UUID b) {
      friends.computeIfAbsent(a, id -> new HashSet<>()).add(b);
      friends.computeIfAbsent(b, id -> new HashSet<>()).add(a);
    }

    @Override
    public boolean areFriends(UUID a, UUID b) {
      return friends.getOrDefault(a, Set.of()).contains(b);
    }

    @Override
    public Set<UUID> friendsOf(UUID player) {
      return Set.copyOf(friends.getOrDefault(player, Set.of()));
    }

    @Override
    public boolean autoAcceptsTeleportFrom(UUID target, UUID requester) {
      return false;
    }

    @Override
    public Optional<String> knownName(UUID player) {
      return Optional.ofNullable(names.get(player));
    }
  }
}
