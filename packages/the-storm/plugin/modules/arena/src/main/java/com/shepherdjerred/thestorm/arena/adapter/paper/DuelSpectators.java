package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/** Spectators own a snapshot, but never occupy a roster slot or count as fighters. */
final class DuelSpectators {
  private final DuelMatches matches;
  private final Map<UUID, Watch> viewers = new HashMap<>();

  record Watch(Player player, Duels court, Duel match, Location seat) {
    boolean contains(Location location) {
      return court.site().viewingArea(location);
    }

    boolean current() {
      return court.running() && court.current().filter(game -> game == match).isPresent();
    }
  }

  DuelSpectators(DuelMatches matches) {
    this.matches = matches;
  }

  Optional<Watch> watch(UUID player) {
    return Optional.ofNullable(viewers.get(player));
  }

  boolean watchable(Player player, Duels court) {
    return player.hasPermission(ArenaPermissions.SPECTATE)
        && court
            .current()
            .filter(game ->
                (game.phase() == Duel.Phase.FIGHTING || game.phase() == Duel.Phase.COUNTDOWN)
                    && (game.rules().visibility() == Duel.Visibility.PUBLIC
                        || game.invited(player.getUniqueId())))
            .isPresent();
  }

  private Stream<String> targets(Player viewer, Duels court) {
    return Stream.concat(
        Stream.of(court.id(), DuelLobby.title(court.id())),
        court.current().orElseThrow().players().keySet().stream()
            .map(id -> viewer.getServer().getPlayer(id))
            .filter(Objects::nonNull)
            .filter(viewer::canSee)
            .map(Player::getName));
  }

  Stream<String> targets(Player viewer) {
    return matches.all().stream()
        .filter(court -> watchable(viewer, court))
        .flatMap(court -> targets(viewer, court));
  }

  void choose(Player player) {
    var visible = matches.all().stream().filter(court -> watchable(player, court)).toList();
    if (visible.isEmpty()) {
      DuelTexts.error(player, ArenaCopy.duelSpectatorUnavailable());
    } else if (visible.size() == 1) {
      spectate(player, visible.getFirst().id());
    } else {
      for (var court : visible) {
        DuelTexts.info(
            player,
            GameAnnouncements.button(
                ArenaCopy.playWatchAt(DuelLobby.title(court.id())),
                "/duel spectate " + court.id()));
      }
    }
  }

  void spectate(Player player, String target) {
    var resolved =
        matches.all().stream()
            .filter(court -> watchable(player, court))
            .filter(court -> targets(player, court).anyMatch(target.strip()::equalsIgnoreCase))
            .findFirst();
    if (resolved.isEmpty()) {
      DuelTexts.error(player, ArenaCopy.duelSpectatorUnavailable());
      return;
    }
    var court = resolved.orElseThrow();
    if (matches.forPlayer(player.getUniqueId()).isPresent()) {
      DuelTexts.error(player, ArenaCopy.duelLocked());
      return;
    }
    if (court.admit(player)) {
      start(player, court, court.current().orElseThrow());
    }
  }

  private void start(Player player, Duels court, Duel match) {
    var id = player.getUniqueId();
    player.closeInventory();
    var watch = new Watch(player, court, match, court.site().spectatorSeat());
    viewers.put(id, watch);
    matches
        .snapshots()
        .capture(
            player,
            court.id(),
            stored -> {
              if (!Objects.equals(viewers.get(id), watch)) return;
              if (!stored) {
                viewers.remove(id);
                DuelTexts.error(player, ArenaCopy.gameSnapshotFailed());
                return;
              }
              if (!watch.current() || !player.isOnline() || player.isDead()) {
                leave(id);
                return;
              }
              player.setGameMode(GameMode.SPECTATOR);
              if (!player.teleport(watch.seat().clone()) || !watch.contains(Places.at(player))) {
                leave(id);
                DuelTexts.error(player, ArenaCopy.duelUnavailable());
                return;
              }
              court.stats().watch(id);
              showWatching(watch);
            });
  }

  boolean showWatching(Player player) {
    var current = watch(player.getUniqueId());
    current.ifPresent(DuelSpectators::showWatching);
    return current.isPresent();
  }

  static void showWatching(Watch watch) {
    DuelTexts.info(
        watch.player(),
        GameAnnouncements.line(
            ArenaCopy.duelSpectatorEntered(DuelLobby.title(watch.court().id())),
            ArenaCopy.playLeave(),
            "/duel leave"));
  }

  void each(Duel game, Consumer<Player> action) {
    for (var watch : viewers.values()) {
      var player = watch.player();
      if (watch.match() == game && player.isOnline() && player.getGameMode() == GameMode.SPECTATOR)
        action.accept(player);
    }
  }

  boolean leave(UUID id) {
    var watch = viewers.remove(id);
    if (watch == null) return false;
    watch.court().stats().unwatch(id);
    var player = watch.player();
    if (player.isOnline()) matches.snapshots().restore(player);
    return true;
  }

  void end(Duel game) {
    viewers.values().stream()
        .filter(watch -> watch.match() == game)
        .toList()
        .forEach(watch -> leave(watch.player().getUniqueId()));
  }
}
