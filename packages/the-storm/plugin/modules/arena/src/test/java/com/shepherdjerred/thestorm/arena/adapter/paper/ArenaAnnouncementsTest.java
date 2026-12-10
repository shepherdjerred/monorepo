package com.shepherdjerred.thestorm.arena.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.app.ArenaHeadlines.Headline;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Kind;
import java.util.List;
import java.util.UUID;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

/** Which arena headlines become in-game announcements, what they say and what they run. */
final class ArenaAnnouncementsTest {

  private static ArenaAnnouncements.Announcement of(Headline headline) {
    return ArenaAnnouncements.announcement("colosseum", headline).orElseThrow();
  }

  private static String said(Headline headline) {
    return PlainTextComponentSerializer.plainText().serialize(of(headline).message());
  }

  @Test
  void aLobbyOpeningInvitesEveryoneToJoinThatArena() {
    var opened = new Headline.LobbyOpened("The Colosseum", "Alice");

    assertThat(of(opened).kind()).isEqualTo(Kind.LOBBY_OPENED);
    assertThat(of(opened).command()).isEqualTo("/arena join colosseum");
    assertThat(said(opened)).isEqualTo("The Colosseum lobby opened by Alice · [Join]");
  }

  @Test
  void aStartOffersToWatchBecauseNobodyCanJoinARunUnderWay() {
    var started = new Headline.Started("colosseum", "The Colosseum", List.of("Alice", "Bob"));

    assertThat(of(started).kind()).isEqualTo(Kind.STARTED);
    assertThat(of(started).command()).isEqualTo("/arena spec colosseum");
    assertThat(said(started)).isEqualTo("The Colosseum started with 2 players · [Watch]");
  }

  @Test
  void aFinishedRunNamesTheFurthestWaveAndOffersTheNextRun() {
    var ended =
        new Headline.RunEnded(
            "colosseum",
            "The Colosseum",
            "Ominous I",
            List.of(
                new Headline.Fighter(UUID.randomUUID(), "Alice", 7),
                new Headline.Fighter(UUID.randomUUID(), "Bob", 9)));

    assertThat(of(ended).kind()).isEqualTo(Kind.FINISHED);
    assertThat(of(ended).command()).isEqualTo("/arena join colosseum");
    assertThat(said(ended)).isEqualTo("The Colosseum run reached wave 9 · [Join next]");
  }

  @Test
  void bossWavesStayOutOfServerChat() {
    assertThat(
            ArenaAnnouncements.announcement(
                "colosseum", new Headline.BossWave("The Colosseum", 2, "The King")))
        .isEmpty();
  }

  @Test
  void survivalMapsShareTheArenaKey() {
    assertThat(ArenaAnnouncements.game("rustworks")).isEqualTo("arena:rustworks");
  }
}
