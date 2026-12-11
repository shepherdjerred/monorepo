package com.shepherdjerred.thestorm.rwf.adapter.paper;

import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Kind;
import com.shepherdjerred.thestorm.rwf.app.JoinGate;
import com.shepherdjerred.thestorm.rwf.app.MatchHeadlines;
import com.shepherdjerred.thestorm.rwf.app.MatchNotification;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/**
 * Announces Search and Destroy in game: a lobby a human opens, a match with humans going live, and
 * its result. Every button runs {@code /rwf join}, which joins the lobby, or during a live match
 * spectates and queues for the next one. Only players the join rollout admits hear them. Main
 * thread; failures are logged, never thrown.
 */
public final class RwfAnnouncements {

  static final String GAME = "rwf";
  static final String JOIN = "/rwf join";

  private final MatchHeadlines headlines = new MatchHeadlines();
  private final GameAnnouncements announcements;
  private final JoinGate gate;
  private final Map<String, String> mapNames;
  private final ComponentLogger logger;

  /**
   * @param announcements the server-wide announcer
   * @param gate the {@code /rwf join} rollout; only players it admits hear an announcement
   * @param mapNames every map id the match can choose, to its display name
   * @param logger reports failures
   */
  public RwfAnnouncements(
      GameAnnouncements announcements,
      JoinGate gate,
      Map<String, String> mapNames,
      ComponentLogger logger) {
    this.announcements = announcements;
    this.gate = gate;
    this.mapNames = Map.copyOf(mapNames);
    this.logger = logger;
  }

  public void accept(MatchNotification notification) {
    try {
      for (var headline : headlines.accept(notification)) {
        announcement(headline)
            .ifPresent(
                found -> announcements.announce(GAME, found.kind(), found.message(), gate::allows));
      }
    } catch (RuntimeException e) {
      logger.error(Component.text("rwf: announcing a match in game failed"), e);
    }
  }

  /** What, if anything, {@code headline} announces in game. */
  Optional<Announcement> announcement(MatchHeadlines.Headline headline) {
    return switch (headline) {
      case MatchHeadlines.Headline.LobbyOpened(var player) ->
          Optional.of(
              new Announcement(
                  Kind.LOBBY_OPENED, "Search and Destroy lobby opened by " + player, "Join"));
      case MatchHeadlines.Headline.Started(var mapId, var players) ->
          Optional.of(
              new Announcement(
                  Kind.STARTED,
                  "Search and Destroy started on "
                      + mapName(mapId)
                      + " with "
                      + players.size()
                      + (players.size() == 1 ? " player" : " players"),
                  "Watch & queue"));
      case MatchHeadlines.Headline.Finished finished ->
          Optional.of(
              new Announcement(
                  Kind.FINISHED,
                  finished
                          .winner()
                          .map(TeamColor::displayName)
                          .map(team -> team + " won")
                          .orElse("Draw")
                      + " on "
                      + mapName(finished.mapId()),
                  "Join next"));
      case MatchHeadlines.Headline.Death _,
          MatchHeadlines.Headline.Killstreak _,
          MatchHeadlines.Headline.BombArmed _,
          MatchHeadlines.Headline.BombDefused _,
          MatchHeadlines.Headline.BombExploded _,
          MatchHeadlines.Headline.LastManStanding _ ->
          Optional.empty();
    };
  }

  private String mapName(String id) {
    var name = mapNames.get(id);
    if (name == null) {
      throw new IllegalStateException("match is on unknown map " + id);
    }
    return name;
  }

  /**
   * One in-game announcement.
   *
   * @param kind what happened
   * @param text what it says, before the button
   * @param button the {@code /rwf join} button's label
   */
  record Announcement(Kind kind, String text, String button) {

    Component message() {
      return GameAnnouncements.line(text, button, JOIN);
    }
  }
}
