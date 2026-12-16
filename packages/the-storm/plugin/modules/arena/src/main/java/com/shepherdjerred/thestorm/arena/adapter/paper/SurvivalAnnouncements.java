package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Eligibility;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Kind;
import java.util.Optional;
import org.bukkit.entity.Player;

/**
 * Team changes are local. Public invitations, starts, milestones and results go out through the
 * shared {@link GameAnnouncements}, so they follow its once-a-minute cadence and {@code
 * /toggle-games}, and reach only players the survival rollout admits.
 */
final class SurvivalAnnouncements {

  private final SurvivalRunner runner;
  private final Optional<GameAnnouncements> announcements;
  private final Eligibility eligible;
  private boolean lobbyShown;

  SurvivalAnnouncements(
      SurvivalRunner runner, Optional<GameAnnouncements> announcements, Eligibility eligible) {
    this.runner = runner;
    this.announcements = announcements;
    this.eligible = eligible;
  }

  void joined(Player player) {
    if (!runner.game().participants().stream().anyMatch(p -> p.id().equals(player.getUniqueId())))
      return;
    runner
        .online()
        .forEach(p -> Texts.info(p, ArenaCopy.survivalAnnounceLobbyJoined(player.getName())));
    if (!lobbyShown) {
      lobbyShown = true;
      publicNotice(
          Kind.LOBBY_OPENED,
          ArenaCopy.survivalAnnounceLobbyForming(runner.world().definition().name()),
          ArenaCopy.survivalAnnounceActionJoin(),
          "join");
    }
  }

  void ready(Player player) {
    var ready = runner.game().player(player.getUniqueId()).orElseThrow().ready();
    var message =
        ready
            ? ArenaCopy.survivalAnnouncePlayerReady(player.getName())
            : ArenaCopy.survivalAnnouncePlayerNotReady(player.getName());
    runner.online().forEach(p -> Texts.info(p, message));
    if (runner.game().phase()
        == com.shepherdjerred.thestorm.arena.domain.survival.SurvivalGame.Phase.COUNTDOWN)
      runner.online().forEach(p -> Texts.info(p, ArenaCopy.survivalAnnounceEveryoneReady()));
  }

  void started() {
    publicNotice(
        Kind.STARTED,
        ArenaCopy.survivalAnnounceRunStarted(runner.world().definition().name()),
        ArenaCopy.survivalAnnounceActionWatch(),
        "spec");
  }

  void cleared() {
    if (runner.game().round() % 5 == 0)
      publicNotice(
          Kind.MILESTONE,
          ArenaCopy.survivalAnnounceRoundMilestone(
              runner.world().definition().name(), runner.game().round()),
          ArenaCopy.survivalAnnounceActionWatch(),
          "spec");
  }

  void ended() {
    publicNotice(
        Kind.FINISHED,
        ArenaCopy.survivalAnnounceRunEndedPublic(
            runner.world().definition().name(), runner.game().round()),
        ArenaCopy.survivalAnnounceActionJoinNext(),
        "join");
    runner
        .online()
        .forEach(p ->
            Texts.info(
                p, ArenaCopy.survivalAnnounceRunEndedLocal(runner.game().round(), runner.id())));
  }

  private void publicNotice(Kind kind, String message, String action, String command) {
    if (runner.game().debug()) return;
    announcements.ifPresent(games ->
        games.announce(
            ArenaAnnouncements.game(runner.id()),
            kind,
            GameAnnouncements.line(message, action, "/arena " + command + " " + runner.id()),
            eligible));
  }

  void reset() {
    lobbyShown = false;
  }
}
