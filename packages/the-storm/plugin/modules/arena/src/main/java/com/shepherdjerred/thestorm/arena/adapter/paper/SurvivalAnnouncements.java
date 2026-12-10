package com.shepherdjerred.thestorm.arena.adapter.paper;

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
        .forEach(p ->
            Texts.info(
                p, player.getName() + " joined the lobby. Click the ready block when ready."));
    if (!lobbyShown) {
      lobbyShown = true;
      publicNotice(
          Kind.LOBBY_OPENED,
          "A " + runner.world().definition().name() + " lobby is forming",
          "Join",
          "join");
    }
  }

  void ready(Player player) {
    var ready = runner.game().player(player.getUniqueId()).orElseThrow().ready();
    var status = ready ? " is ready." : " is no longer ready.";
    runner.online().forEach(p -> Texts.info(p, player.getName() + status));
    if (runner.game().phase()
        == com.shepherdjerred.thestorm.arena.domain.survival.SurvivalGame.Phase.COUNTDOWN)
      runner.online().forEach(p -> Texts.info(p, "Everyone is ready · starting in ten seconds."));
  }

  void started() {
    publicNotice(
        Kind.STARTED, runner.world().definition().name() + " has started", "Watch", "spec");
  }

  void cleared() {
    if (runner.game().round() % 5 == 0)
      publicNotice(
          Kind.MILESTONE,
          runner.world().definition().name() + " survived round " + runner.game().round(),
          "Watch",
          "spec");
  }

  void ended() {
    publicNotice(
        Kind.FINISHED,
        runner.world().definition().name() + " ended at round " + runner.game().round(),
        "Join the next run",
        "join");
    runner
        .online()
        .forEach(p ->
            Texts.info(
                p,
                "Run ended at round "
                    + runner.game().round()
                    + ". Belongings restored; /arena join "
                    + runner.id()
                    + " to play again."));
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
