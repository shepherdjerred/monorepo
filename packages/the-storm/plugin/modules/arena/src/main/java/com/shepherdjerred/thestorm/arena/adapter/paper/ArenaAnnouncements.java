package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaHeadlines;
import com.shepherdjerred.thestorm.arena.app.ArenaNotification;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Eligibility;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Kind;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/**
 * Announces the Mob Arena in game: a lobby someone opens ({@code [Join]}), a run starting ({@code
 * [Watch]}, since nobody can join a run under way) and a finished run ({@code [Join next]}).
 * Survival maps announce through {@code SurvivalAnnouncements} instead. Main thread; failures are
 * logged, never thrown.
 */
public final class ArenaAnnouncements {

  private final ArenaHeadlines headlines = new ArenaHeadlines();
  private final GameAnnouncements announcements;
  private final ComponentLogger logger;

  public ArenaAnnouncements(GameAnnouncements announcements, ComponentLogger logger) {
    this.announcements = announcements;
    this.logger = logger;
  }

  public void accept(ArenaNotification notification) {
    try {
      var arenaId = notification.after().setup().arenaId();
      for (var headline : headlines.accept(notification)) {
        announcement(arenaId, headline)
            .ifPresent(found ->
                announcements.announce(
                    game(arenaId), found.kind(), found.message(), Eligibility.everyone()));
      }
    } catch (RuntimeException e) {
      logger.error(Component.text("arena: announcing a run in game failed"), e);
    }
  }

  /** The announcement key for {@code arenaId}, shared with the survival maps. */
  static String game(String arenaId) {
    return "arena:" + arenaId;
  }

  /** What, if anything, {@code headline} announces in game. */
  static Optional<Announcement> announcement(String arenaId, ArenaHeadlines.Headline headline) {
    return switch (headline) {
      case ArenaHeadlines.Headline.LobbyOpened(var arena, var player) ->
          Optional.of(
              new Announcement(
                  Kind.LOBBY_OPENED,
                  ArenaCopy.announceLobbyOpened(arena, player),
                  ArenaCopy.announceActionJoin(),
                  "/arena join " + arenaId));
      case ArenaHeadlines.Headline.Started(var _, var arena, var fighters) ->
          Optional.of(
              new Announcement(
                  Kind.STARTED,
                  fighters.size() == 1
                      ? ArenaCopy.announceStartedSingular(arena, fighters.size())
                      : ArenaCopy.announceStartedPlural(arena, fighters.size()),
                  ArenaCopy.announceActionWatch(),
                  "/arena spec " + arenaId));
      case ArenaHeadlines.Headline.RunEnded run ->
          Optional.of(
              new Announcement(
                  Kind.FINISHED,
                  ArenaCopy.announceRunEnded(run.arena(), run.furthest()),
                  ArenaCopy.announceActionJoinNext(),
                  "/arena join " + arenaId));
      case ArenaHeadlines.Headline.BossWave _ -> Optional.empty();
    };
  }

  /**
   * One in-game announcement.
   *
   * @param kind what happened
   * @param text what it says, before the button
   * @param button the button's label
   * @param command what the button runs
   */
  record Announcement(Kind kind, String text, String button, String command) {

    Component message() {
      return GameAnnouncements.line(text, button, command);
    }
  }
}
