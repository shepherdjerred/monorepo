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
  private final Snapshots snapshots;
  private final Map<UUID, Watch> viewers = new HashMap<>();

  record Watch(Player player, Duels court, Duel match, Location seat) {
    boolean contains(Location location) {
      return court.viewingArea(location);
    }

    boolean current() {
      return court.running() && court.current().filter(game -> game == match).isPresent();
    }
  }

  DuelSpectators(Snapshots snapshots) {
    this.snapshots = snapshots;
  }

  Optional<Watch> watch(UUID player) {
    return Optional.ofNullable(viewers.get(player));
  }

  void start(Player player, Duels court, Duel match) {
    var id = player.getUniqueId();
    player.closeInventory();
    var watch = new Watch(player, court, match, court.spectatorSeat());
    viewers.put(id, watch);
    snapshots.capture(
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
    if (player.isOnline()) snapshots.restore(player);
    return true;
  }

  void end(Duel game) {
    viewers.values().stream()
        .filter(watch -> watch.match() == game)
        .toList()
        .forEach(watch -> leave(watch.player().getUniqueId()));
  }
}
