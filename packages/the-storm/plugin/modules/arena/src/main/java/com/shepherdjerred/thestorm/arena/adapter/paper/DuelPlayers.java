package com.shepherdjerred.thestorm.arena.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.snapshot.ItemData;
import com.shepherdjerred.thestorm.core.snapshot.PlayerStates;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.event.inventory.InventoryType;
import org.jspecify.annotations.Nullable;

/**
 * Only the main thread touches the roster. A life always starts from the same durable inventory.
 */
final class DuelPlayers {
  private record Entry(Location spawn, int slot, double absorption) {}

  private final Map<UUID, Entry> entries = new HashMap<>();
  private final Map<UUID, ItemData> kits = new HashMap<>();
  private final Map<UUID, Long> lives = new HashMap<>();
  private final DuelMatches matches;
  private final PaperContext context;
  private final DuelCourt court;
  private final DuelGear gear;
  private @Nullable UUID moving;
  private @Nullable Location target;
  private long lastCount;

  DuelPlayers(PaperContext context, DuelCourt court, DuelGear gear, DuelMatches matches) {
    this.context = context;
    this.court = court;
    this.gear = gear;
    this.matches = matches;
  }

  boolean inside(UUID id) {
    var player = context.server().getPlayer(id);
    return player != null && court.contains(Places.at(player));
  }

  void updateHud(Duel game, Instant deadline, Map<UUID, Instant> respawns) {
    var seconds = remaining(deadline);
    if (game.phase() == Duel.Phase.COUNTDOWN && seconds != lastCount && seconds <= 3) {
      game.players()
          .forEach((id, team) -> DuelPresentation.count(requirePlayer(id), team, seconds));
    }
    lastCount = seconds;
    matches
        .spectators()
        .each(
            game,
            viewer ->
                context
                    .hud()
                    .actionBars()
                    .show(
                        viewer,
                        ActionBarChannel.Source.ARENA,
                        Component.text(
                            ArenaCopy.playWatching(
                                DuelLobby.title(court.id()),
                                game.score(Duel.Team.RED),
                                game.score(Duel.Team.BLUE),
                                seconds),
                            com.shepherdjerred.thestorm.core.text.HouseStyle.BRAND),
                        Duration.ofMillis(500)));
    for (var id : game.players().keySet()) {
      var label =
          game.phase() == Duel.Phase.COUNTDOWN
              ? ArenaCopy.duelCountdown(game.round(), seconds)
              : ArenaCopy.duelScore(
                  game.round(),
                  game.score(Duel.Team.RED),
                  game.score(Duel.Team.BLUE),
                  seconds,
                  game.lives(id));
      if (respawns.containsKey(id)) label = ArenaCopy.duelRespawn(remaining(respawns.get(id)));
      else if (game.phase() == Duel.Phase.FIGHTING && game.lives(id) == 0)
        label = ArenaCopy.playOut();
      context
          .hud()
          .actionBars()
          .show(
              requirePlayer(id),
              ActionBarChannel.Source.ARENA,
              Component.text(label),
              Duration.ofMillis(500));
    }
  }

  private long remaining(Instant end) {
    return Math.max(
        0, Math.ceilDiv(Duration.between(context.time().instant(), end).toMillis(), 1000));
  }

  Player requirePlayer(UUID id) {
    var player = context.server().getPlayer(id);
    if (player == null || !player.isOnline() || player.isDead()) {
      throw new IllegalStateException("Duel fighter unavailable at " + court.id());
    }
    return player;
  }

  void announce(Duel game, String message) {
    for (var id : game.players().keySet()) {
      var player = context.server().getPlayer(id);
      if (player != null) DuelTexts.info(player, message);
    }
  }

  boolean readyToSave(Player player) {
    var view = player.getOpenInventory();
    var top = view.getTopInventory();
    return player.getItemOnCursor().isEmpty()
        && (top == null || (view.getType() == InventoryType.CRAFTING && top.isEmpty()));
  }

  void reserve(Player player, Duel duel) {
    var id = player.getUniqueId();
    entries.put(
        id,
        new Entry(
            court.spawn(duel, id),
            player.getInventory().getHeldItemSlot(),
            player.getAbsorptionAmount()));
  }

  boolean saved(UUID id, ItemData inventory) {
    kits.put(id, inventory);
    return kits.size() == entries.size();
  }

  long life(UUID id) {
    return lives.getOrDefault(id, 0L);
  }

  boolean entering(UUID id, Location destination) {
    return id.equals(moving) && destination.equals(target);
  }

  void spawn(Player player, Duel duel) {
    var id = player.getUniqueId();
    var entry = requireNonNull(entries.get(id));
    lives.put(id, matches.nextLife());
    reset(player);
    move(player, entry.spawn());
    gear.equip(player, duel.rules(), requireNonNull(kits.get(id)));
    if (duel.gear() == Duel.Gear.BYO) player.getInventory().setHeldItemSlot(entry.slot());
  }

  void watch(Player player) {
    var id = player.getUniqueId();
    lives.remove(id);
    reset(player);
    PlayerStates.wipe(player, GameMode.SPECTATOR);
    move(player, court.stand(requireNonNull(entries.get(id)).spawn()));
  }

  private void move(Player player, Location destination) {
    moving = player.getUniqueId();
    target = destination;
    try {
      if (!player.teleport(destination.clone())
          || !Places.at(player).getBlock().equals(destination.getBlock())) {
        throw new IllegalStateException("Duel teleport refused or redirected at " + court.id());
      }
    } finally {
      moving = null;
      target = null;
    }
  }

  private static void reset(Player player) {
    player.setAbsorptionAmount(0);
    player.setFireTicks(0);
    player.setFallDistance(0);
    player.setVelocity(new org.bukkit.util.Vector());
  }

  void restore(UUID id) {
    var entry = entries.remove(id);
    if (entry == null) return;
    kits.remove(id);
    lives.remove(id);
    var player = context.server().getPlayer(id);
    if (player == null) return; // The normal login listener restores the durable row.
    context.hud().actionBars().clear(id, ActionBarChannel.Source.ARENA);
    var snapshots = matches.snapshots();
    if (snapshots.holds(id)) {
      reset(player);
      snapshots.restore(player);
      if (!player.isDead()) {
        player.getInventory().setHeldItemSlot(entry.slot());
        player.setAbsorptionAmount(entry.absorption());
      }
    }
  }

  void restoreAll() {
    for (var id : Set.copyOf(entries.keySet())) {
      context.guarded("restoring a player from " + court.id(), () -> restore(id));
    }
  }
}
