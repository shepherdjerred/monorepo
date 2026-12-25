package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.shepherdjerred.thestorm.essentials.testing.PaperHarness.messages;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqHomeStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqPlayerStore;
import com.shepherdjerred.thestorm.essentials.domain.home.Home;
import com.shepherdjerred.thestorm.essentials.domain.place.PlaceName;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import com.shepherdjerred.thestorm.essentials.testing.FakeFriends;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.MovingPlayer;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Path;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** {@code /home share}, {@code /homes <player>} and {@code /home <player> <name>}. */
final class SharedHomesTest {

  private static final Position FARM = new Position("world", 3.5, 5, 3.5, 0, 0);

  @TempDir Path directory;
  PaperHarness harness;
  JooqHomeStore homes;
  final FakeFriends friends = new FakeFriends();
  PlayerMock alice;
  PlayerMock bob;
  final FakeWallets wallets = new FakeWallets();

  @BeforeEach
  void start() {
    harness = PaperHarness.start(directory, wallets);
    homes = new JooqHomeStore(harness.database);
    alice = join("Alice");
    bob = join("Bob");
    wallets.deposit(new AccountId.Player(bob.getUniqueId()), 100);
    wallets.deposit(new AccountId.Player(alice.getUniqueId()), 100);
    var known = new JooqPlayerStore(harness.database);
    harness.until(() -> known.all().join().size() == 2);
    // A first join ends with a trip to the newcomer spawn; tests start once both have made it.
    harness.until(() -> atNewcomerSpawn(alice) && atNewcomerSpawn(bob));
    homes.set(alice.getUniqueId(), new Home(new PlaceName("farm"), FARM), 5).join();
    messages(alice);
    messages(bob);
  }

  private PlayerMock join(String name) {
    var player = new MovingPlayer(harness.server, name);
    harness.server.addPlayer(player);
    return player;
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  private void friendsModuleOn() {
    harness.services.provide(Friends.class, friends);
  }

  private long balance(PlayerMock player) {
    return wallets.balanceOf(new AccountId.Player(player.getUniqueId()));
  }

  /** PaperHarness puts the newcomer spawn at 0.5, 5, 0.5. */
  private static boolean atNewcomerSpawn(PlayerMock player) {
    var at = player.getLocation();
    return at.getX() == 0.5 && at.getY() == 5 && at.getZ() == 0.5;
  }

  private static void assertAtFarm(PlayerMock player) {
    var at = player.getLocation();
    assertThat(at.getX()).isEqualTo(FARM.x());
    assertThat(at.getZ()).isEqualTo(FARM.z());
  }

  private boolean farmShared() {
    return !homes.sharedHomes(alice.getUniqueId()).join().isEmpty();
  }

  @Test
  void ownersShareAndUnshareAHomeAndSeeItInTheirList() {
    alice.performCommand("home share farm on");
    harness.awaitMessage(alice, "Shared home farm. Friends can visit it with /home Alice farm.");
    assertThat(farmShared()).isTrue();

    alice.performCommand("homes");
    harness.awaitMessage(alice, "farm (shared)");

    alice.performCommand("home share farm off");
    harness.awaitMessage(alice, "Home farm is no longer shared.");
    assertThat(farmShared()).isFalse();
  }

  @Test
  void theBedAndUnknownHomesCannotBeShared() {
    alice.performCommand("home share bed on");
    harness.awaitMessage(alice, "Your bed can't be shared.");

    alice.performCommand("home share nowhere on");
    harness.awaitMessage(alice, "You have no home called nowhere.");
    assertThat(farmShared()).isFalse();
  }

  @Test
  void aHomeCalledShareStillWorksAsAnOwnHome() {
    homes.set(alice.getUniqueId(), new Home(new PlaceName("share"), FARM), 5).join();
    // Away from spawn, so the trip home is paid (leaving spawn itself is free).
    alice.teleport(new org.bukkit.Location(alice.getWorld(), 500, 64, 500));

    alice.performCommand("home share");

    assertThat(harness.awaitMessage(alice, "Teleported to home share."))
        .noneMatch(message -> message.contains("Use /home share"));
    assertAtFarm(alice);
    assertThat(balance(alice)).isEqualTo(75);
  }

  @Test
  void aFriendListsOnlyTheHomesSharedWithThem() {
    friendsModuleOn();
    friends.befriend(alice.getUniqueId(), bob.getUniqueId());
    homes.set(alice.getUniqueId(), new Home(new PlaceName("secret"), FARM), 5).join();
    homes.share(alice.getUniqueId(), new PlaceName("farm"), true).join();

    bob.performCommand("homes Alice");

    harness.awaitMessage(bob, "Alice's shared homes: farm. Visit one with /home Alice <name>.");
  }

  @Test
  void aStrangerIsToldTheyAreNotFriendsWithoutLearningWhatIsShared() {
    friendsModuleOn();
    homes.share(alice.getUniqueId(), new PlaceName("farm"), true).join();

    bob.performCommand("homes Alice");
    assertThat(messages(bob))
        .anyMatch(message -> message.contains("You are not friends with Alice."));

    bob.performCommand("home Alice farm");
    assertThat(messages(bob))
        .anyMatch(message -> message.contains("You are not friends with Alice."));
  }

  @Test
  void nothingCanBeVisitedWhileTheFriendsModuleIsOff() {
    homes.share(alice.getUniqueId(), new PlaceName("farm"), true).join();

    bob.performCommand("home Alice farm");

    assertThat(messages(bob))
        .anyMatch(message -> message.contains("Friends are switched off, so shared homes"));
  }

  @Test
  void aFriendCannotVisitAHomeThatIsNotShared() {
    friendsModuleOn();
    friends.befriend(alice.getUniqueId(), bob.getUniqueId());

    bob.performCommand("home Alice farm");

    harness.awaitMessage(bob, "Alice has no homes shared with you.");
  }

  @Test
  void aFriendMustNameASharedHome() {
    friendsModuleOn();
    friends.befriend(alice.getUniqueId(), bob.getUniqueId());
    homes.share(alice.getUniqueId(), new PlaceName("farm"), true).join();

    bob.performCommand("home Alice castle");

    harness.awaitMessage(bob, "Alice has no shared home called castle. Shared with you: farm");
  }

  @Test
  void nobodyIsTeleportedToTheirOwnSharedHomeThroughTheFriendForm() {
    friendsModuleOn();

    alice.performCommand("home Alice farm");

    assertThat(messages(alice))
        .anyMatch(message -> message.contains("Use /home <name> to go to your own homes."));
  }

  @Test
  void aFriendVisitsASharedHomeEvenWhileTheOwnerIsOffline() {
    friendsModuleOn();
    friends.befriend(alice.getUniqueId(), bob.getUniqueId());
    homes.share(alice.getUniqueId(), new PlaceName("farm"), true).join();
    alice.disconnect();
    // Away from spawn, so the visit is paid (leaving spawn itself is free).
    bob.teleport(new org.bukkit.Location(bob.getWorld(), 500, 64, 500));
    messages(bob);

    bob.performCommand("home Alice farm");

    harness.awaitMessage(bob, "Teleported to ");
    assertAtFarm(bob);
    assertThat(balance(bob)).isEqualTo(75);
  }
}
