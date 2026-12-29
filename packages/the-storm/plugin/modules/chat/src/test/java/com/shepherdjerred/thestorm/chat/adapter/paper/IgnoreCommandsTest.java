package com.shepherdjerred.thestorm.chat.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;

import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.chat.app.IdentityService;
import com.shepherdjerred.thestorm.chat.app.IdentityStore;
import com.shepherdjerred.thestorm.core.players.IgnoreLookup;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.TimeUnit;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.plugin.PluginDescriptionFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * {@code /ignore}, {@code /block}, {@code /ignorelist} and {@code /unblock} on MockBukkit with the
 * chat module and a real SQLite player directory, so offline players resolve as on the server.
 */
final class IgnoreCommandsTest {

  @TempDir Path directory;

  private ServerMock server;
  private ChatTestPlugin plugin;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    ChatTestPlugin.directory = directory;
    plugin =
        MockBukkit.loadWith(
            ChatTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", ChatTestPlugin.class.getName()));
    var chat = plugin.services.require(ChatService.class);
    tickUntil(chat::ready);
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private void tickUntil(java.util.function.BooleanSupplier condition) {
    var deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
    while (!condition.getAsBoolean()) {
      if (System.nanoTime() > deadline) {
        fail("condition not met within 10s");
      }
      server.getScheduler().performOneTick();
      Thread.onSpinWait();
    }
  }

  private PlayerMock join(String name) throws Exception {
    var player = server.addPlayer(name);
    plugin
        .players()
        .recordJoin(player.getUniqueId(), name, Instant.EPOCH)
        .get(10, TimeUnit.SECONDS);
    return player;
  }

  /** Ticks until {@code player} receives a line containing {@code text}; returns what they saw. */
  private List<String> awaitLine(PlayerMock player, String text) {
    var seen = new ArrayList<String>();
    tickUntil(() -> {
      for (var message = player.nextComponentMessage();
          message != null;
          message = player.nextComponentMessage()) {
        seen.add(PlainTextComponentSerializer.plainText().serialize(message));
      }
      return seen.stream().anyMatch(line -> line.contains(text));
    });
    return seen;
  }

  @Test
  void anOfflinePlayerWhoHasJoinedCanBeIgnoredListedAndUnblocked() throws Exception {
    var alice = join("Alice");
    var bob = join("Bob");
    bob.disconnect();
    var ignores = plugin.services.require(IgnoreLookup.class);

    alice.performCommand("ignore bob");

    assertThat(awaitLine(alice, "no longer see"))
        .contains("[Chat]: You no longer see messages or requests from Bob.");
    assertThat(ignores.ignores(alice.getUniqueId(), bob.getUniqueId())).isTrue();
    assertThat(ignores.ignores(bob.getUniqueId(), alice.getUniqueId())).isFalse();

    alice.performCommand("ignorelist");
    assertThat(awaitLine(alice, "You ignore")).contains("[Chat]: You ignore: Bob");

    alice.performCommand("unblock Bob");
    assertThat(awaitLine(alice, "again")).contains("[Chat]: You see messages from Bob again.");
    assertThat(ignores.ignores(alice.getUniqueId(), bob.getUniqueId())).isFalse();
  }

  @Test
  void blockIgnoresAnOnlinePlayer() throws Exception {
    var alice = join("Alice");
    var bob = join("Bob");

    alice.performCommand("block Bob");

    assertThat(awaitLine(alice, "no longer see"))
        .contains("[Chat]: You no longer see messages or requests from Bob.");
    assertThat(
            plugin
                .services
                .require(IgnoreLookup.class)
                .ignores(alice.getUniqueId(), bob.getUniqueId()))
        .isTrue();
  }

  @Test
  void blockAndUnblockUseTheSameNicknameOwner() throws Exception {
    var alice = join("Alice");
    var bob = join("Bob");
    var identities = plugin.services.require(IdentityService.class);
    tickUntil(identities::ready);
    var id = bob.getUniqueId();
    identities
        .change(
            id,
            identity -> identity.named(Optional.of("Maple")),
            new IdentityStore.Audit(id, Instant.EPOCH, "nick"))
        .get(10, TimeUnit.SECONDS);
    alice.performCommand("block mApLe");
    assertThat(awaitLine(alice, "no longer see"))
        .contains("[Chat]: You no longer see messages or requests from Bob.");
    alice.performCommand("unblock Maple");
    assertThat(awaitLine(alice, "again")).contains("[Chat]: You see messages from Bob again.");
  }

  @Test
  void anUnknownNameIsRefusedClearly() throws Exception {
    var alice = join("Alice");

    alice.performCommand("ignore Nobody");

    assertThat(awaitLine(alice, "Nobody named"))
        .contains("[Chat]: Nobody named Nobody has played on The Storm.");
    alice.performCommand("ignore");
    assertThat(awaitLine(alice, "not ignoring")).contains("[Chat]: You are not ignoring anyone.");
  }

  /**
   * Online staff. Offline staff are recognised by operator status, which MockBukkit's {@code
   * OfflinePlayerMock.isOp} cannot report (it looks itself up in a set of ids), so the real-server
   * suite covers that case in {@code essentials-expansion.e2e.test.ts}.
   */
  @Test
  void onlineStaffCannotBeIgnored() throws Exception {
    var alice = join("Alice");
    var moderator = join("Moderator");
    moderator.setOp(true);

    alice.performCommand("ignore Moderator");

    assertThat(awaitLine(alice, "Staff")).contains("[Chat]: Staff cannot be ignored.");
  }

  @Test
  void staffAreNeverBlockedEvenWhenAnOldIgnoreNamesThem() throws Exception {
    var alice = join("Alice");
    var bob = join("Bob");
    alice.performCommand("ignore Bob");
    awaitLine(alice, "no longer see");

    bob.setOp(true);

    assertThat(
            plugin
                .services
                .require(IgnoreLookup.class)
                .ignores(alice.getUniqueId(), bob.getUniqueId()))
        .isFalse();
  }
}
