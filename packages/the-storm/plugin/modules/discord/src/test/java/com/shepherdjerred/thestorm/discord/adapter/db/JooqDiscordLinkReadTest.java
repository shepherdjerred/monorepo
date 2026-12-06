package com.shepherdjerred.thestorm.discord.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.discord.app.Links.Link;
import java.nio.file.Path;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqDiscordLinkReadTest {

  private static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  private static final UUID BOB = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  private static final UUID CHARLIE = UUID.fromString("00000000-0000-0000-0000-00000000000c");
  private static final Instant T0 = Instant.parse("2026-10-11T12:00:00Z");

  @TempDir Path directory;
  private StormDatabase database;
  private JooqLinkStore store;
  private JooqDiscordLinkRead read;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("discord.db"));
    database.migrate("discord", getClass().getClassLoader());
    store = new JooqLinkStore(database);
    read = new JooqDiscordLinkRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void reportsLinkedStatusAndAllLinkedPlayers() {
    assertThat(read.isLinked(ALICE).join()).isFalse();
    assertThat(read.allLinkedPlayers().join()).isEmpty();

    store.link(new Link(ALICE, 1001L, false), T0).join();
    store.link(new Link(BOB, 1002L, true), T0).join();

    assertThat(read.isLinked(ALICE).join()).isTrue();
    assertThat(read.isLinked(BOB).join()).isTrue();
    assertThat(read.isLinked(CHARLIE).join()).isFalse();
    assertThat(read.allLinkedPlayers().join()).containsExactlyInAnyOrder(ALICE, BOB);

    store.unlinkPlayer(ALICE).join();
    assertThat(read.isLinked(ALICE).join()).isFalse();
    assertThat(read.allLinkedPlayers().join()).containsExactly(BOB);
  }
}
