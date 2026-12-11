package com.shepherdjerred.thestorm.rwf.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Kind;
import com.shepherdjerred.thestorm.rwf.app.JoinGate;
import com.shepherdjerred.thestorm.rwf.app.MatchHeadlines.Headline;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

/** Which match headlines become in-game announcements, and what they say. */
final class RwfAnnouncementsTest {

  private final RwfAnnouncements announcements =
      new RwfAnnouncements(
          (game, kind, message, eligible) -> {},
          JoinGate.open(),
          Map.of("training-yard", "Training Yard"),
          ComponentLogger.logger(RwfAnnouncementsTest.class));

  private String said(Headline headline) {
    return PlainTextComponentSerializer.plainText()
        .serialize(announcements.announcement(headline).orElseThrow().message());
  }

  private Kind kind(Headline headline) {
    return announcements.announcement(headline).orElseThrow().kind();
  }

  @Test
  void aLobbyOpeningInvitesEveryoneToJoin() {
    var opened = new Headline.LobbyOpened("Alice");

    assertThat(kind(opened)).isEqualTo(Kind.LOBBY_OPENED);
    assertThat(said(opened)).isEqualTo("Search and Destroy lobby opened by Alice · [Join]");
  }

  @Test
  void aStartNamesTheMapAndHowManyPlay() {
    var started = new Headline.Started("training-yard", List.of("Alice", "Bob"));

    assertThat(kind(started)).isEqualTo(Kind.STARTED);
    assertThat(said(started))
        .isEqualTo("Search and Destroy started on Training Yard with 2 players · [Watch & queue]");
    assertThat(said(new Headline.Started("training-yard", List.of("Alice"))))
        .isEqualTo("Search and Destroy started on Training Yard with 1 player · [Watch & queue]");
  }

  @Test
  void aResultNamesTheWinnerOrADraw() {
    var won = finished(Optional.of(TeamColor.RED));

    assertThat(kind(won)).isEqualTo(Kind.FINISHED);
    assertThat(said(won)).isEqualTo("Red Team won on Training Yard · [Join next]");
    assertThat(said(finished(Optional.empty()))).isEqualTo("Draw on Training Yard · [Join next]");
  }

  @Test
  void inMatchMomentsStayOutOfServerChat() {
    for (var headline :
        List.<Headline>of(
            new Headline.Death("{victim} died", "Alice", Optional.empty()),
            new Headline.Killstreak("Alice", 3, Optional.empty()),
            new Headline.BombArmed(List.of("Alice"), Optional.of("Blue Team"), false),
            new Headline.BombDefused(List.of("Alice"), Optional.empty(), false),
            new Headline.BombExploded("Blue Team", false),
            new Headline.LastManStanding("Alice", "Red Team"))) {
      assertThat(announcements.announcement(headline)).as(headline.toString()).isEmpty();
    }
  }

  @Test
  void anUnknownMapIsABrokenContract() {
    assertThatThrownBy(() -> announcements.announcement(new Headline.Started("nowhere", List.of())))
        .isInstanceOf(IllegalStateException.class);
  }

  private static Headline finished(Optional<TeamColor> winner) {
    return new Headline.Finished(
        "training-yard",
        winner,
        List.of("Alice"),
        List.of("Alice"),
        Duration.ofMinutes(5),
        List.of(UUID.randomUUID()));
  }
}
