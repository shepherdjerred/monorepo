package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static java.time.format.DateTimeFormatter.ofPattern;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.essentials.app.ModerationService;
import com.shepherdjerred.thestorm.essentials.domain.moderation.PendingWarning;
import java.time.Duration;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/**
 * Shows staff warnings to their player: at once when the player is online, otherwise a few seconds
 * after their next join, once the arrival messages have landed. Each warning is claimed in storage
 * before it is shown, so it appears once; one claimed for a player who has left by then goes back
 * to wait for their next join.
 */
final class WarningDelivery implements Listener {

  /** How long after a join warnings wait, so they are not buried by the arrival messages. */
  static final Duration AFTER_JOIN = Duration.ofSeconds(5);

  private static final int SUBTITLE_LENGTH = 60;
  private static final DateTimeFormatter WHEN =
      ofPattern("yyyy-MM-dd HH:mm 'UTC'").withZone(ZoneOffset.UTC);

  private final PaperRuntime runtime;
  private final ModerationService moderation;

  WarningDelivery(PaperRuntime runtime, ModerationService moderation) {
    this.runtime = runtime;
    this.moderation = moderation;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    runtime
        .scheduler()
        .runOnMainThreadLater(
            AFTER_JOIN,
            () -> {
              if (player.isOnline()) {
                deliver(player);
              }
            });
  }

  /** Claims and shows {@code player}'s waiting warnings. Call on the main thread. */
  void deliver(Player player) {
    runtime.onMain(
        moderation.claimWarnings(player.getUniqueId()),
        "delivering warnings",
        warnings -> {
          if (warnings.isEmpty()) {
            return;
          }
          if (!player.isOnline()) {
            runtime.logFailure(
                moderation.releaseWarnings(warnings), "returning undelivered warnings");
            return;
          }
          show(player, warnings);
        });
  }

  private static void show(Player player, List<PendingWarning> warnings) {
    for (var warning : warnings) {
      Say.error(
          player,
          Say.WARNING,
          "Staff warned you: "
              + warning.reason()
              + " (from "
              + warning.actor().name()
              + ", "
              + WHEN.format(warning.at())
              + ")");
    }
    Say.info(
        player,
        Say.WARNING,
        "Please follow the /rules. If you think this is a mistake, use /ticket to tell staff.");
    player.showTitle(title(warnings));
  }

  /** The title for {@code warnings}: one warning's reason, or how many there are. */
  static Title title(List<PendingWarning> warnings) {
    var subtitle =
        warnings.size() == 1
            ? shorten(warnings.getFirst().reason())
            : warnings.size() + " warnings: read chat";
    return Title.title(
        Component.text("Staff warning", NamedTextColor.RED),
        Component.text(subtitle, NamedTextColor.GOLD));
  }

  private static String shorten(String reason) {
    return reason.length() <= SUBTITLE_LENGTH
        ? reason
        : reason.substring(0, SUBTITLE_LENGTH - 1) + "…";
  }
}
