package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.destroystokyo.paper.event.player.PlayerStartSpectatingEntityEvent;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.player.PlayerTeleportEvent.TeleportCause;

/** Both match types keep their free camera inside the arena that admitted it. */
final class SpectatorListener implements Listener {
  private final Arenas arenas;

  SpectatorListener(Arenas arenas) {
    this.arenas = arenas;
  }

  private Optional<Predicate<Location>> boundary(UUID id) {
    return arenas
        .watcher(id)
        .<Predicate<Location>>map(watch -> watch::contains)
        .or(() ->
            arenas
                .duelFor(id)
                .filter(court -> court.viewing(id))
                .map(court -> court.site()::viewingArea))
        .or(() -> arenas.watchingMobArena(id).map(runner -> runner.world()::contains));
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void move(PlayerMoveEvent event) {
    if (event instanceof PlayerTeleportEvent || !event.hasChangedPosition()) return;
    var player = event.getPlayer();
    boundary(player.getUniqueId())
        .ifPresent(inside -> {
          if (player.getGameMode() != GameMode.SPECTATOR || !inside.test(event.getTo())) {
            event.setCancelled(true);
          }
        });
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void teleport(PlayerTeleportEvent event) {
    var id = event.getPlayer().getUniqueId();
    if (arenas.snapshots().restoring(id)) return;
    boundary(id)
        .ifPresent(inside -> {
          if (event.getCause() != TeleportCause.PLUGIN || !inside.test(event.getTo())) {
            event.setCancelled(true);
          }
        });
  }

  // A followed entity may cross a wall or portal without moving the camera through a player event.
  @EventHandler(ignoreCancelled = true)
  void follow(PlayerStartSpectatingEntityEvent event) {
    if (boundary(event.getPlayer().getUniqueId()).isPresent()) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void command(PlayerCommandPreprocessEvent event) {
    var player = event.getPlayer();
    if (boundary(player.getUniqueId()).isEmpty()) return;
    var command = event.getMessage().strip().toLowerCase(Locale.ROOT);
    if (command.startsWith("/")) command = command.substring(1);
    switch (command) {
      case "duel", "arena", "ma", "mobarena" -> {
        event.setCancelled(true);
        arenas
            .watcher(player.getUniqueId())
            .ifPresentOrElse(
                DuelSpectators::showWatching,
                () ->
                    SpectatorListener.leaveHint(
                        player, arenas.watchingMobArena(player.getUniqueId()).isPresent()));
      }
      case "arena leave",
          "arena l",
          "ma leave",
          "ma l",
          "mobarena leave",
          "mobarena l",
          "duel leave",
          "duel status" -> {}
      default -> {
        event.setCancelled(true);
        leaveHint(player, arenas.watchingMobArena(player.getUniqueId()).isPresent());
      }
    }
  }

  static void leaveHint(org.bukkit.entity.Player player, boolean mobArena) {
    var line =
        com.shepherdjerred.thestorm.messages.app.GameAnnouncements.line(
            mobArena ? ArenaCopy.playMobExit() : ArenaCopy.duelLocked(),
            ArenaCopy.playLeave(),
            mobArena ? "/arena leave" : "/duel leave");
    if (mobArena) Texts.info(player, line);
    else DuelTexts.info(player, line);
  }

  static void updateMobViewers(ArenaRunner runner) {
    for (var member : runner.members()) {
      if (!(member instanceof com.shepherdjerred.thestorm.arena.domain.game.Member.Watcher))
        continue;
      var context = runner.world().context();
      var player = context.server().getPlayer(member.id());
      if (player != null && player.getGameMode() == GameMode.SPECTATOR)
        context
            .hud()
            .actionBars()
            .show(
                player,
                com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source.ARENA_HINT,
                net.kyori.adventure.text.Component.text(
                    ArenaCopy.playMobExit(),
                    com.shepherdjerred.thestorm.core.text.HouseStyle.BRAND),
                java.time.Duration.ofMillis(500));
    }
  }
}
