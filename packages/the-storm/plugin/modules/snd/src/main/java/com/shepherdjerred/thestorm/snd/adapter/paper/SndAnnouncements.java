package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Kind;
import com.shepherdjerred.thestorm.snd.app.JoinGate;
import com.shepherdjerred.thestorm.snd.app.MatchHeadlines;
import com.shepherdjerred.thestorm.snd.app.MatchNotification;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/**
 * Announces Search and Destroy in game: a lobby a human opens, a match with humans going live, and
 * its result. Every button runs {@code /snd join}, which joins the lobby, or during a live match
 * spectates and queues for the next one. Only players the join rollout admits hear them. Main
 * thread; failures are logged, never thrown.
 */
public final class SndAnnouncements {

  static final String GAME = "rwf";
  static final String JOIN = "/snd join";

  private final MatchHeadlines headlines = new MatchHeadlines();
  private final GameAnnouncements announcements;
  private final JoinGate gate;
  private final Map<String, String> mapNames;
  private final ComponentLogger logger;

  /**
   * @param announcements the server-wide announcer
   * @param gate the {@code /snd join} rollout; only players it admits hear an announcement
   * @param mapNames every map id the match can choose, to its display name
   * @param logger reports failures
   */
  public SndAnnouncements(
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
                  Kind.LOBBY_OPENED,
                  SndCopy.announceLobbyOpened(player),
                  SndCopy.announceActionJoin()));
      case MatchHeadlines.Headline.Started(var mapId, var players) ->
          Optional.of(
              new Announcement(
                  Kind.STARTED,
                  players.size() == 1
                      ? SndCopy.announceStartedSingular(mapName(mapId), players.size())
                      : SndCopy.announceStartedPlural(mapName(mapId), players.size()),
                  SndCopy.announceActionWatchQueue()));
      case MatchHeadlines.Headline.Finished finished ->
          Optional.of(
              new Announcement(
                  Kind.FINISHED,
                  SndCopy.announceResultLine(
                      finished
                          .winner()
                          .map(TeamColor::displayName)
                          .map(SndCopy::announceWinnerPrefix)
                          .orElseGet(SndCopy::announceDrawPrefix),
                      mapName(finished.mapId())),
                  SndCopy.announceActionJoinNext()));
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
   * @param button the {@code /snd join} button's label
   */
  record Announcement(Kind kind, String text, String button) {

    Component message() {
      return GameAnnouncements.line(text, button, JOIN);
    }
  }
}
