package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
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

  void spectate(Player player, String id) {
    var court = matches.byId(id).orElseThrow();
    if (!watchable(player, court)) {
      Texts.error(player, ArenaCopy.duelSpectatorUnavailable());
      return;
    }
    if (matches.forPlayer(player.getUniqueId()).isPresent()) {
      Texts.error(player, ArenaCopy.duelLocked());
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
                Texts.error(player, ArenaCopy.gameSnapshotFailed());
                return;
              }
              if (!watch.current() || !player.isOnline() || player.isDead()) {
                leave(id);
                return;
              }
              player.setGameMode(GameMode.SPECTATOR);
              if (!player.teleport(watch.seat().clone()) || !watch.contains(Places.at(player))) {
                leave(id);
                Texts.error(player, ArenaCopy.duelUnavailable());
                return;
              }
              Texts.info(player, ArenaCopy.duelSpectatorEntered(DuelLobby.title(court.id())));
            });
  }

  boolean leave(UUID id) {
    var watch = viewers.remove(id);
    if (watch == null) return false;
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
