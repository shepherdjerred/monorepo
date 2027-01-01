package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Phase;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** One court, one lobby, and no inventory swap until all players have accepted the same rules. */
final class Duels {
  private final PaperContext context;
  private final DuelMatches matches;
  private final DuelCourt court;
  private final DuelPlayers players;
  private final Map<UUID, Instant> respawns = new HashMap<>();
  private final DuelShots shots = new DuelShots();
  private @Nullable DuelLobby lobby;
  private @Nullable Duel match;
  private Instant deadline = Instant.MIN;
  private boolean transitioning;

  Duels(PaperContext context, DuelCourt court, DuelGear gear, DuelMatches matches) {
    this.context = context;
    this.matches = matches;
    this.court = court;
    players = new DuelPlayers(context, court, gear, matches);
  }

  String id() {
    return court.id();
  }

  void bindLobby(DuelLobby lobby) {
    this.lobby = lobby;
  }

  Optional<Duel> current() {
    return Optional.ofNullable(match);
  }

  boolean enrolled(UUID player) {
    return match != null && match.contains(player);
  }

  boolean running() {
    return match != null && match.phase() != Phase.LOBBY;
  }

  boolean fighting(UUID id) {
    return match != null && match.alive(id) && players.inside(id);
  }

  boolean runningAt(Location location) {
    return running() && court.contains(location);
  }

  boolean floorAt(Location location) {
    return court.contains(location);
  }

  boolean equipped(UUID id) {
    var game = match;
    return fighting(id)
        || (game != null
            && game.phase() == Phase.COUNTDOWN
            && game.contains(id)
            && players.life(id) > 0
            && players.inside(id));
  }

  boolean entering(UUID id, Location destination) {
    return players.entering(id, destination);
  }

  boolean viewingArea(Location location) {
    return court.viewingArea(location);
  }

  Location spectatorSeat() {
    return court.spectatorSeat();
  }

  boolean canHit(UUID attacker, UUID victim) {
    return match != null
        && match.canHit(attacker, victim)
        && players.inside(attacker)
        && players.inside(victim);
  }

  boolean allies(UUID id, UUID other) {
    var game = match;
    return game != null
        && fighting(id)
        && fighting(other)
        && game.players().get(id) == game.players().get(other);
  }

  Optional<ArenaSessions.Duel> session(UUID id) {
    var game = match;
    if (game == null || game.phase() == Phase.LOBBY || !game.contains(id)) return Optional.empty();
    var rules = game.rules();
    return Optional.of(
        new ArenaSessions.Duel(players.life(id), fighting(id), rules.skills(), rules.spells()));
  }

  DuelShots shots() {
    return shots;
  }

  boolean open(Player host, DuelRules rules) {
    if (match != null) {
      Texts.error(host, ArenaCopy.duelBusy());
      return false;
    }
    if (!admit(host)) return false;
    match = new Duel(host.getUniqueId(), rules);
    deadline = context.time().instant().plus(Duration.ofMinutes(5));
    return true;
  }

  boolean admit(Player player) {
    return matches.admit(this, player);
  }

  /** Asynchronous work belongs to this particular lobby. An old callback cannot start a rematch. */
  void prepare(Duel game) {
    if (game != match || game.phase() != Phase.PREPARING) return;
    deadline = context.time().instant().plusSeconds(30);
    players.announce(game, ArenaCopy.duelPreparing());
    var _ =
        court
            .load()
            .whenCompleteAsync(
                (ignored, failure) ->
                    guarded(
                        game,
                        () -> {
                          if (failure != null || !court.available()) {
                            finish(game, ArenaCopy.duelUnavailable());
                            return;
                          }
                          court.clearAmbientEnemies();
                          capture(game);
                        }),
                context.mainThread());
  }

  private void capture(Duel game) {
    for (var id : game.players().keySet()) {
      var player = players.requirePlayer(id);
      if (!admit(player)) {
        finish(game, ArenaCopy.duelFailed());
        return;
      }
      if (!players.readyToSave(player)) {
        finish(game, ArenaCopy.duelInventoryBusy());
        return;
      }
      players.reserve(player, game);
    }
    for (var id : game.players().keySet()) {
      if (game != match) return;
      matches
          .snapshots()
          .captureFrozen(
              players.requirePlayer(id),
              court.id(),
              saved ->
                  guarded(
                      game,
                      () -> {
                        if (saved.isEmpty()) {
                          finish(game, ArenaCopy.gameSnapshotFailed());
                        } else if (players.saved(id, saved.orElseThrow())) {
                          game.countdown();
                          countdown(game);
                        }
                      }));
    }
  }

  private void countdown(Duel game) {
    shots.clear();
    respawns.clear();
    for (var id : game.players().keySet()) players.spawn(players.requirePlayer(id), game);
    deadline = context.time().instant().plusSeconds(5);
    players.updateHud(game, deadline, respawns);
  }

  private void fight(Duel game) {
    game.fight();
    deadline = context.time().instant().plus(Duration.ofMinutes(game.rules().minutes()));
    game.players()
        .forEach((id, team) ->
            Texts.info(players.requirePlayer(id), ArenaCopy.duelStart(DuelLobby.teamName(team))));
  }

  /** Cancel lethal damage immediately. Let the attack finish before changing either inventory. */
  void defeat(Player player) {
    var game = match;
    var id = player.getUniqueId();
    if (game == null || !game.alive(id)) return;
    game.defeat(id);
    players.announce(game, ArenaCopy.duelDefeated(player.getName()));
    shots.remove(id);
    if (game.phase() != Phase.FIGHTING) {
      transition(game);
      return;
    }
    var round = game.round();
    context
        .scheduler()
        .runOnMainThread(() ->
            guarded(
                game,
                () -> {
                  if (game.phase() != Phase.FIGHTING || game.round() != round || !game.contains(id))
                    return;
                  players.watch(player);
                  if (game.lives(id) == 0) {
                    Texts.info(player, ArenaCopy.duelWatching());
                  } else {
                    respawns.put(
                        id, context.time().instant().plusSeconds(game.rules().respawnSeconds()));
                    respawn(game, id);
                  }
                }));
  }

  private void respawn(Duel game, UUID id) {
    if (!context.time().instant().isBefore(respawns.get(id))) {
      respawns.remove(id);
      if (game.respawn(id)) players.spawn(players.requirePlayer(id), game);
    }
  }

  private void transition(Duel game) {
    if (transitioning) return;
    transitioning = true;
    context
        .scheduler()
        .runOnMainThread(() ->
            guarded(
                game,
                () -> {
                  transitioning = false;
                  if (game.phase() == Phase.FINISHED) complete(game);
                  else countdown(game);
                }));
  }

  void tick() {
    var game = match;
    if (game != null && !transitioning) guarded(game, () -> pulse(game));
  }

  private void pulse(Duel game) {
    if (!context.time().instant().isBefore(deadline)) {
      switch (game.phase()) {
        case LOBBY -> finish(game, ArenaCopy.duelLobbyExpired());
        case PREPARING -> finish(game, ArenaCopy.duelFailed());
        case COUNTDOWN -> fight(game);
        case FIGHTING -> {
          game.timeout();
          players.announce(game, ArenaCopy.duelDraw());
          if (game.phase() == Phase.FINISHED) finish(game, ArenaCopy.duelExpired());
          else countdown(game);
        }
        case FINISHED -> complete(game);
      }
    }
    if (game != match || game.phase() == Phase.LOBBY || game.phase() == Phase.PREPARING) return;
    shots.tick(this);
    for (var id : java.util.Set.copyOf(respawns.keySet())) respawn(game, id);
    players.updateHud(game, deadline, respawns);
  }

  void leave(Player player) {
    if (!enrolled(player.getUniqueId())) {
      Texts.error(player, ArenaCopy.commandNotInArena());
      return;
    }
    withdraw(player.getUniqueId());
    Texts.info(player, ArenaCopy.duelLeft());
  }

  void withdraw(UUID id) {
    var game = match;
    if (game == null || !game.contains(id)) return;
    var phase = game.phase();
    game.leave(id);
    respawns.remove(id);
    shots.remove(id);
    players.restore(id);
    if (game.phase() == Phase.FINISHED) complete(game);
    else if (game.phase() == Phase.LOBBY && lobby != null) lobby.departed(this, id);
    else if (phase == Phase.FIGHTING && game.phase() == Phase.COUNTDOWN) transition(game);
  }

  private void complete(Duel game) {
    finish(
        game,
        game.winner()
            .map(team -> ArenaCopy.duelWon(DuelLobby.teamName(team), DuelLobby.title(id())))
            .orElseGet(ArenaCopy::duelCancelled));
  }

  void stop() {
    try {
      if (match != null) finish(match, ArenaCopy.duelCancelled());
    } finally {
      court.unbind();
    }
  }

  private void finish(Duel game, String message) {
    if (match != game) return;
    game.cancel();
    match = null;
    matches.spectators().end(game);
    transitioning = false;
    respawns.clear();
    shots.clear();
    try {
      players.announce(game, message);
    } finally {
      players.restoreAll();
      court.release();
      if (lobby != null) lobby.refresh(this);
    }
  }

  private void guarded(Duel game, Runnable action) {
    if (game != match) return;
    context.guarded(
        "running a duel at " + id(), action, () -> finish(game, ArenaCopy.duelFailed()));
  }
}
