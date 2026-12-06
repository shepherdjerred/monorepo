package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import java.time.Instant;
import java.util.EnumMap;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/** Team changes are local; public invitations and milestones have a bounded cadence. */
final class SurvivalAnnouncements {
  private enum Kind {
    LOBBY,
    START,
    MILESTONE,
    END
  }

  private final SurvivalRunner runner;
  private final Map<Kind, Instant> next = new EnumMap<>(Kind.class);
  private boolean lobbyShown;

  SurvivalAnnouncements(SurvivalRunner runner) {
    this.runner = runner;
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
          Kind.LOBBY,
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
        Kind.START,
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
        Kind.END,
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
    var now = runner.context().time().instant();
    if (runner.game().debug() || now.isBefore(next.getOrDefault(kind, Instant.MIN))) return;
    next.put(kind, now.plusSeconds(60));
    var link =
        Component.text(action, NamedTextColor.GREEN)
            .clickEvent(ClickEvent.runCommand("/arena " + command + " " + runner.id()));
    var text = Component.text(message).append(link);
    runner.context().server().getOnlinePlayers().forEach(p -> Texts.info(p, text));
  }

  void reset() {
    lobbyShown = false;
  }
}
