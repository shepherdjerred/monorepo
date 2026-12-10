package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.shepherdjerred.thestorm.essentials.testing.PaperHarness.messages;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.essentials.testing.FakeFriends;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Path;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * {@code /tpa} to a friend who turned on {@code /friend settings tpa on} goes straight through.
 * {@code /tpahere} never does, and neither does anyone who is not a friend.
 */
final class FriendTpaTest {

  @TempDir Path directory;
  PaperHarness harness;
  final FakeFriends friends = new FakeFriends();
  PlayerMock alice;
  PlayerMock bob;
  PlayerMock carol;

  @BeforeEach
  void start() {
    var wallets = new FakeWallets();
    harness = PaperHarness.start(directory, wallets);
    alice = harness.server.addPlayer("Alice");
    bob = harness.server.addPlayer("Bob");
    carol = harness.server.addPlayer("Carol");
    for (var player : new PlayerMock[] {alice, bob, carol}) {
      wallets.deposit(new AccountId.Player(player.getUniqueId()), 100);
    }
    drain();
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  private void friendsModuleOn() {
    harness.services.provide(Friends.class, friends);
  }

  private void drain() {
    messages(alice);
    messages(bob);
    messages(carol);
  }

  @Test
  void aFriendWithAutoAcceptOnIsTeleportedToWithoutAsking() {
    friendsModuleOn();
    friends.befriend(alice.getUniqueId(), bob.getUniqueId()).autoAccept(bob.getUniqueId());

    alice.performCommand("tpa Bob");

    assertThat(messages(alice)).anyMatch(message -> message.contains("Bob accepted your request"));
    var heard = messages(bob);
    assertThat(heard).anyMatch(message -> message.contains("Your friend Alice is teleporting"));
    assertThat(heard).noneMatch(message -> message.contains("wants to teleport to you"));
    bob.performCommand("tpaccept");
    assertThat(messages(bob)).anyMatch(message -> message.contains("no teleport requests"));
  }

  @Test
  void aFriendWithAutoAcceptOffIsAskedAsUsual() {
    friendsModuleOn();
    friends.befriend(alice.getUniqueId(), bob.getUniqueId());

    alice.performCommand("tpa Bob");

    assertThat(messages(alice)).noneMatch(message -> message.contains("accepted your request"));
    assertThat(messages(bob)).anyMatch(message -> message.contains("Alice wants to teleport"));
  }

  @Test
  void aStrangerIsAskedEvenWhenTheTargetHasAutoAcceptOn() {
    friendsModuleOn();
    friends.autoAccept(bob.getUniqueId());

    alice.performCommand("tpa Bob");

    assertThat(messages(alice)).noneMatch(message -> message.contains("accepted your request"));
    assertThat(messages(bob)).anyMatch(message -> message.contains("Alice wants to teleport"));
  }

  @Test
  void tpahereIsNeverAutoAcceptedBecauseItMovesTheTarget() {
    friendsModuleOn();
    friends.befriend(alice.getUniqueId(), bob.getUniqueId()).autoAccept(bob.getUniqueId());

    alice.performCommand("tpahere Bob");

    assertThat(messages(alice)).noneMatch(message -> message.contains("accepted your request"));
    assertThat(messages(bob))
        .anyMatch(message -> message.contains("Alice wants you to teleport to them"));
  }

  @Test
  void withTheFriendsModuleOffNothingIsAutoAccepted() {
    friends.befriend(alice.getUniqueId(), bob.getUniqueId()).autoAccept(bob.getUniqueId());

    alice.performCommand("tpa Bob");

    assertThat(messages(alice)).noneMatch(message -> message.contains("accepted your request"));
    assertThat(messages(bob)).anyMatch(message -> message.contains("Alice wants to teleport"));
  }

  @Test
  void aTargetWhoIsAlreadyTeleportingIsAskedInsteadOfAutoAccepted() {
    friendsModuleOn();
    friends.befriend(alice.getUniqueId(), bob.getUniqueId()).autoAccept(bob.getUniqueId());
    bob.performCommand("spawn");
    drain();

    alice.performCommand("tpa Bob");

    assertThat(messages(alice)).noneMatch(message -> message.contains("accepted your request"));
    assertThat(messages(bob)).anyMatch(message -> message.contains("Alice wants to teleport"));
  }
}
