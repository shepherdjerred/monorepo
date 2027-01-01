package com.shepherdjerred.thestorm.mail.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.updates.UpdateMailFeed;
import com.shepherdjerred.thestorm.mail.adapter.db.JooqLetters;
import com.shepherdjerred.thestorm.mail.app.Letters;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.event.player.PlayerJoinEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class UpdateMailListenerTest {
  private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
  private static final Letters.Limits LIMITS = new Letters.Limits(2000, 1, 50);

  @TempDir Path directory;
  private ServerMock server;
  private StormDatabase database;
  private JooqLetters letters;
  private ComponentLogger logger;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    logger = MockBukkit.createMockPlugin().getComponentLogger();
    database = StormDatabase.open(directory.resolve("mail.db"));
    database.migrate("mail", getClass().getClassLoader());
    letters = new JooqLetters(database);
  }

  @AfterEach
  void stop() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void returningPlayersReceiveSeparateUpdateLettersAndKeepTheirOriginalReceipt() throws Exception {
    var original = returningPlayer("Original");
    var first = returningPlayer("First");
    var second = returningPlayer("Second");
    var announcement = new UpdateMailFeed.UpdateLetter(UUID.randomUUID(), "A server update");
    var legacy =
        new Letters.Letter(
            announcement.id(),
            Letters.SERVER,
            "The Storm",
            original.getUniqueId(),
            announcement.body(),
            NOW,
            false);
    assertThat(await(letters.post(legacy, LIMITS)).isOk()).isTrue();
    assertThat(await(letters.read(original.getUniqueId(), legacy.id(), NOW))).isPresent();

    var listener =
        new UpdateMailListener(() -> NOW, logger, letters, _ -> Optional.of(announcement));
    listener.onJoin(new PlayerJoinEvent(original, Component.empty()));
    listener.onJoin(new PlayerJoinEvent(first, Component.empty()));
    listener.onJoin(new PlayerJoinEvent(second, Component.empty()));
    listener.onJoin(new PlayerJoinEvent(first, Component.empty()));

    assertThat(await(letters.inbox(original.getUniqueId())))
        .singleElement()
        .satisfies(letter -> {
          assertThat(letter.id()).isEqualTo(legacy.id());
          assertThat(letter.read()).isTrue();
        });
    var firstInbox = await(letters.inbox(first.getUniqueId()));
    var secondInbox = await(letters.inbox(second.getUniqueId()));
    assertThat(firstInbox).extracting(Letters.Letter::text).containsExactly(announcement.body());
    assertThat(secondInbox).extracting(Letters.Letter::text).containsExactly(announcement.body());
    assertThat(firstInbox.getFirst().id()).isNotEqualTo(secondInbox.getFirst().id());

    assertThat(await(letters.delete(first.getUniqueId(), firstInbox.getFirst().id()))).isTrue();
    listener.onJoin(new PlayerJoinEvent(first, Component.empty()));
    assertThat(await(letters.inbox(first.getUniqueId()))).isEmpty();
  }

  private PlayerMock returningPlayer(String name) {
    var player = server.addPlayer(name);
    server.getPlayerList().disconnectPlayer(player);
    server.addPlayer(player);
    return player;
  }

  private static <T> T await(CompletableFuture<T> work) throws Exception {
    return work.get(10, TimeUnit.SECONDS);
  }
}
