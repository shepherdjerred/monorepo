package com.shepherdjerred.thestorm.friends.adapter.paper;

import static com.shepherdjerred.thestorm.friends.adapter.paper.FriendsHarness.messages;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.players.PlayerJoinAnnouncementEvent;
import com.shepherdjerred.thestorm.core.players.PlayerNameSuggestions;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import java.nio.file.Path;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** /friend command flows, login requests and friends' online and offline notices. */
final class FriendsPaperTest {

  @TempDir Path directory;
  private FriendsHarness harness;

  @BeforeEach
  void start() {
    harness = FriendsHarness.start(directory);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  @Test
  void theFriendsAliasShowsCatalogHelpAndStillListsFriends() {
    var alice = harness.join("Alice");
    messages(alice);

    alice.performCommand("friends ?");
    assertThat(messages(alice))
        .anyMatch(line -> line.contains("/friend settings notify <on|off>"))
        .anyMatch(line -> line.contains("https://docs.ts-mc.net/commands/friends/"));

    alice.performCommand("friends");
    assertThat(messages(alice)).anyMatch(line -> line.contains("You have no friends yet."));
  }

  @Test
  void aRequestAndItsAcceptMakeFriendsAndTellBoth() {
    var alice = harness.join("Alice");
    var bob = harness.join("Bob");
    messages(alice);
    messages(bob);

    assertThat(confirm(alice, "friend add Bob", "Friend request sent to Bob."))
        .contains("[Friends]: Friend request sent to Bob.");
    var request = next(bob);
    assertThat(FriendsHarness.plain(request))
        .isEqualTo("[Friends]: Alice wants to be friends. [Accept] [Deny]");
    assertThat(clicks(request)).containsExactly("/friend accept Alice", "/friend deny Alice");

    assertThat(confirm(bob, "friend accept Alice", "You and Alice are now friends."))
        .contains("[Friends]: You and Alice are now friends.");
    assertThat(messages(alice))
        .containsExactly("[Friends]: Bob accepted your friend request. You are now friends.");
    assertThat(harness.friends().areFriends(alice.getUniqueId(), bob.getUniqueId())).isTrue();

    bob.performCommand("friend list");
    assertThat(messages(bob)).containsExactly("[Friends]: Your friends (1/100):", "Alice - online");
  }

  @Test
  void addingBackSomeoneWhoAskedAcceptsAndAddingYourselfIsRefused() {
    var alice = harness.join("Alice");
    var bob = harness.join("Bob");
    confirm(alice, "friend add Bob", "Friend request sent");

    confirm(bob, "friend add alice", "You and Alice are now friends.");
    harness.run(alice, "friend add Bob", "You and Bob are already friends.");
    harness.run(alice, "friend add Alice", "You can't add yourself as a friend.");
    harness.run(alice, "friend add Nobody", "Nobody named Nobody has played on The Storm.");
  }

  @Test
  void anOfflinePlayerSeesWaitingRequestsWhenTheyLogIn() {
    var alice = harness.join("Alice");
    var carolId = harness.offline("Carol");

    confirm(alice, "friend add Carol", "Friend request sent to Carol.");
    alice.performCommand("friend requests");
    var outgoing = messages(alice);
    assertThat(outgoing).containsExactly("[Friends]: Waiting for their answer:", "Carol [Cancel]");

    var carol = harness.join(new PlayerMock(harness.server, "Carol", carolId));
    var header = next(carol);
    var line = next(carol);
    assertThat(FriendsHarness.plain(header))
        .isEqualTo("[Friends]: You have a friend request waiting:");
    assertThat(FriendsHarness.plain(line)).isEqualTo("Alice [Accept] [Deny]");
    assertThat(clicks(line)).containsExactly("/friend accept Alice", "/friend deny Alice");

    harness.run(carol, "friend deny Alice", "You turned down Alice's friend request.");
    assertThat(harness.friends().areFriends(alice.getUniqueId(), carolId)).isFalse();
    carol.performCommand("friend requests");
    assertThat(messages(carol)).containsExactly("[Friends]: You have no friend requests waiting.");
  }

  @Test
  void removingAFriendAndWithdrawingARequest() {
    var alice = harness.join("Alice");
    var bob = harness.join("Bob");
    var dave = harness.offline("Dave");
    confirm(alice, "friend add Bob", "Friend request sent");
    confirm(bob, "friend accept Alice", "now friends");
    confirm(alice, "friend add Dave", "Friend request sent");

    confirm(alice, "friend remove Dave", "You took back your friend request to Dave.");
    confirm(bob, "friend remove Alice", "Alice is no longer your friend.");

    assertThat(harness.friends().friendsOf(alice.getUniqueId())).isEmpty();
    assertThat(harness.friends().knownName(dave)).contains("Dave");
    harness.run(bob, "friend remove Alice", "Alice isn't your friend.");
  }

  @Test
  void friendsHearWhenAFriendComesOnlineOrLeavesUnlessTheyTurnedItOff() {
    var alice = harness.join("Alice");
    var bob = harness.join("Bob");
    befriend(alice, bob);

    bob.disconnect();
    assertThat(messages(alice)).containsExactly("[Friends]: Bob went offline.");
    var bobAgain = harness.join(new PlayerMock(harness.server, "Bob", bob.getUniqueId()));
    assertThat(messages(alice)).containsExactly("[Friends]: Bob is now online.");

    harness.run(alice, "friend settings notify off", "You will no longer hear");
    var carol = harness.join("Carol");
    befriend(carol, alice);
    bobAgain.disconnect();
    assertThat(messages(alice)).isEmpty();
    alice.performCommand("friend settings");
    assertThat(messages(alice))
        .containsExactly(
            "[Friends]: Friend suggestions: on. Change with /friend settings suggestions on or off.",
            "[Friends]: Friends online notices: off. Accept friends' /tpa without asking: off.");
    assertThat(messages(carol)).isEmpty();
  }

  @Test
  void vanishedStaffAreNeverAnnouncedListedOnlineOrSuggested() {
    var alice = harness.join("Alice");
    var staffId = UUID.randomUUID();
    var bob = harness.join("Bob");
    befriend(alice, bob);
    var staff = harness.join(new PlayerMock(harness.server, "Staff", staffId));
    befriend(alice, staff);
    staff.disconnect();
    messages(alice);

    var returning = new PlayerMock(harness.server, "Staff", staffId);
    PlayerVisibility.set(returning, true);
    harness.join(returning);
    assertThat(messages(alice)).as("a hidden join is not announced").isEmpty();

    alice.performCommand("friend list");
    assertThat(messages(alice))
        .containsExactly("[Friends]: Your friends (2/100):", "Bob - online", "Staff - offline");

    var suggestions = new PlayerNameSuggestions(harness.server, Optional.of(harness.friends()));
    assertThat(suggestions.names(alice, "", PlayerNameSuggestions.Scope.ONLINE))
        .containsExactly("Bob");
    assertThat(suggestions.names(alice, "", PlayerNameSuggestions.Scope.ONLINE_AND_OFFLINE_FRIENDS))
        .as("a hidden friend looks offline")
        .containsExactly("Bob", "Staff");

    returning.disconnect();
    assertThat(messages(alice)).as("a hidden quit is not announced").isEmpty();
    PlayerVisibility.restore(staffId, false);
  }

  @Test
  void aDeferredJoinIsAnnouncedOnlyWhenItResolvesVisible() {
    var alice = harness.join("Alice");
    var bob = harness.join("Bob");
    befriend(alice, bob);
    bob.disconnect();
    messages(alice);

    var token = PlayerVisibility.deferJoinAnnouncement(bob.getUniqueId());
    var back = harness.join(new PlayerMock(harness.server, "Bob", bob.getUniqueId()));
    assertThat(messages(alice)).isEmpty();
    PlayerVisibility.resolveJoinAnnouncement(bob.getUniqueId(), token);
    harness.server.getPluginManager().callEvent(new PlayerJoinAnnouncementEvent(back, false));
    assertThat(messages(alice)).isEmpty();
    harness.server.getPluginManager().callEvent(new PlayerJoinAnnouncementEvent(back, true));
    assertThat(messages(alice)).containsExactly("[Friends]: Bob is now online.");
  }

  private static String code(java.util.List<String> lines) {
    return lines.stream()
        .filter(line -> line.contains("/friend confirm "))
        .findFirst()
        .orElseThrow()
        .split("/friend confirm ", 2)[1]
        .split("\\.", 2)[0];
  }

  private java.util.List<String> confirm(PlayerMock actor, String command, String expected) {
    var lines = harness.run(actor, command, "/friend confirm ");
    var code = code(lines);
    return harness.run(actor, "friend confirm " + code, expected);
  }

  @Test
  void bothMenuReviewAndTypedConsentAreRequiredAndCannotBeDelegated() {
    var actor = harness.join("Zara");
    var other = harness.join("Frog");
    var screens = new java.util.ArrayList<Screen>();
    harness.services.provide(StormScreens.class, (viewer, screen) -> screens.add(screen));
    var lines = harness.run(actor, "friend add Frog", "/friend confirm ");
    var code = code(lines);
    assertThat(messages(other)).isEmpty();
    select(screens.getLast(), "cancel", actor);
    harness.run(actor, "friend confirm " + code, "expired");
    assertThat(messages(other)).isEmpty();
    confirm(actor, "friend add Frog", "Friend request sent");
    var request = harness.run(other, "friends add Zara", "/friend confirm ");
    var approval = code(request);
    DelegatedCommand.run(() -> other.performCommand("friends confirm " + approval));
    assertThat(harness.friends().areFriends(actor.getUniqueId(), other.getUniqueId())).isFalse();
    select(screens.getLast(), "next", other);
    var confirm = screens.getLast();
    assertThat(harness.friends().areFriends(actor.getUniqueId(), other.getUniqueId())).isFalse();
    select(confirm, "confirm", other);
    harness.until(() -> harness.friends().areFriends(actor.getUniqueId(), other.getUniqueId()));
    harness.run(other, "friend confirm " + approval, "expired");
  }

  @Test
  void delegatedOfflineLookupDoesNotOpenAnAsynchronousReview() {
    var actor = harness.join("Zara");
    harness.offline("Frog");
    var screens = new java.util.ArrayList<Screen>();
    harness.services.provide(StormScreens.class, (viewer, screen) -> screens.add(screen));
    DelegatedCommand.run(() -> actor.performCommand("friend add Frog"));
    harness.run(actor, "friend add Unknown", "Nobody named");
    assertThat(screens).isEmpty();
    assertThat(DelegatedCommand.active()).isFalse();
  }

  private static void select(Screen screen, String action, PlayerMock actor) {
    screen.actions().stream()
        .filter(button -> button.id().equals(action))
        .findFirst()
        .orElseThrow()
        .onSelect()
        .accept(actor);
  }

  private void befriend(PlayerMock a, PlayerMock b) {
    confirm(a, "friend add " + b.getName(), "Friend request sent");
    confirm(b, "friend accept " + a.getName(), "now friends");
    messages(a);
    messages(b);
  }

  private static java.util.List<String> clicks(Component component) {
    var commands = new java.util.ArrayList<String>();
    collect(component, commands);
    return commands;
  }

  private static Component next(PlayerMock player) {
    return java.util.Objects.requireNonNull(
        player.nextComponentMessage(), "no component message was sent to " + player.getName());
  }

  private static void collect(Component component, java.util.List<String> into) {
    var click = component.clickEvent();
    if (click != null && click.payload() instanceof ClickEvent.Payload.Text text) {
      into.add(text.value());
    }
    component.children().forEach(child -> collect(child, into));
  }
}
