package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Phase;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelTally;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** One court, one lobby, and no inventory swap until all players have accepted the same rules. */
final class Duels extends DuelAccess {
  private final PaperContext context;
  private final DuelMatches matches;
  private final Map<UUID, Instant> respawns = new HashMap<>();
  private DuelTally stats;

  DuelTally stats() {
    return stats;
  }

  private final DuelShots shots = new DuelShots();
  private final DuelPresentation presentation;
  private @Nullable DuelLobby lobby;
  private Instant deadline = Instant.MIN;
  private boolean transitioning;

  Duels(PaperContext context, DuelCourt court, DuelGear gear, DuelMatches matches) {
    super(context, court, gear, matches);
    this.context = context;
    stats = new DuelTally(context.time());
    this.matches = matches;
    presentation = new DuelPresentation(context, matches, court.id());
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

  boolean celebrating() {
    return transitioning;
  }

  DuelCourt site() {
    return court;
  }

  DuelShots shots() {
    return shots;
  }

  boolean open(Player host, DuelRules rules) {
    if (match != null) {
      DuelTexts.error(host, ArenaCopy.duelBusy());
      return false;
    }
    if (!admit(host)) return false;
    stats = new DuelTally(context.time());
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
                          stats.roster(game, member -> players.requirePlayer(member).getName());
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
    presentation.countdown(game);
    players.updateHud(game, deadline, respawns);
  }

  private void fight(Duel game) {
    game.fight();
    stats.fight(game);
    deadline = context.time().instant().plus(Duration.ofMinutes(game.rules().minutes()));
    presentation.fight(game);
  }

  /** Cancel lethal damage immediately. Let the attack finish before changing either inventory. */
  void defeat(Player player, @Nullable Player killer) {
    var game = match;
    var id = player.getUniqueId();
    if (game == null || !game.alive(id)) return;
    var losingTeam = game.players().get(id);
    stats.death(id, killer == null ? id : killer.getUniqueId(), court.point(Places.at(player)));
    game.defeat(id);
    presentation.defeat(player, killer, game);
    shots.remove(id);
    if (game.phase() != Phase.FIGHTING) {
      transition(game, opposite(losingTeam), false);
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
                    DuelTexts.info(player, ArenaCopy.duelWatching());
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
      if (game.respawn(id)) {
        var player = players.requirePlayer(id);
        players.spawn(player, game);
        stats.respawn(id, court.point(Places.at(player)));
      }
    }
  }

  private static Duel.Team opposite(Duel.@Nullable Team team) {
    return team == Duel.Team.RED ? Duel.Team.BLUE : Duel.Team.RED;
  }

  private void transition(Duel game, Duel.@Nullable Team winner, boolean timeout) {
    if (transitioning) return;
    transitioning = true;
    respawns.clear();
    shots.clear();
    deadline = context.time().instant().plusSeconds(game.phase() == Phase.FINISHED ? 5 : 3);
    stats.roundEnd(
        game, winner == null ? "draw" : winner.name().toLowerCase(java.util.Locale.ROOT), false);
    presentation.celebrate(game, winner, timeout);
  }

  void tick() {
    var game = match;
    if (game != null) guarded(game, () -> pulse(game));
  }

  private void pulse(Duel game) {
    if (transitioning) {
      if (context.time().instant().isBefore(deadline)) {
        presentation.intermission(game, deadline);
        return;
      }
      transitioning = false;
      if (game.phase() == Phase.FINISHED) complete(game);
      else countdown(game);
      return;
    }
    if (!context.time().instant().isBefore(deadline)) {
      switch (game.phase()) {
        case LOBBY -> finish(game, ArenaCopy.duelLobbyExpired());
        case PREPARING -> finish(game, ArenaCopy.duelFailed());
        case COUNTDOWN -> fight(game);
        case FIGHTING -> {
          game.timeout();
          transition(game, null, true);
          return;
        }
        case FINISHED -> complete(game);
      }
    }
    if (game != match || game.phase() == Phase.LOBBY || game.phase() == Phase.PREPARING) return;
    shots.tick(this);
    for (var id : java.util.Set.copyOf(respawns.keySet())) respawn(game, id);
    players.updateHud(game, deadline, respawns);
  }

  void withdraw(UUID id) {
    var game = match;
    if (game == null || !game.contains(id)) return;
    var phase = game.phase();
    var departingTeam = game.players().get(id);
    if (phase == Phase.FINISHED) {
      game.release(id);
      players.restore(id);
      return;
    }
    var exiting = context.server().getPlayer(id);
    if (exiting != null) stats.leave(id, court.point(Places.at(exiting)));
    game.leave(id);
    if (game.phase() == Phase.FINISHED && game.winner().isPresent())
      stats.roundEnd(
          game, game.winner().orElseThrow().name().toLowerCase(java.util.Locale.ROOT), true);
    respawns.remove(id);
    shots.remove(id);
    players.restore(id);
    if (game.phase() == Phase.FINISHED) complete(game);
    else if (game.phase() == Phase.LOBBY && lobby != null) lobby.departed(this, id);
    else if (phase == Phase.FIGHTING && game.phase() == Phase.COUNTDOWN)
      transition(game, opposite(departingTeam), false);
  }

  private void complete(Duel game) {
    finish(
        game,
        game.winner()
            .map(team -> ArenaCopy.duelWon(DuelLobby.teamName(team), DuelLobby.title(id())))
            .orElseGet(() ->
                presentation.started() ? ArenaCopy.duelExpired() : ArenaCopy.duelCancelled()));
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
    var leader =
        stats
            .leader()
            .map(p ->
                ArenaCopy.historyLeader(
                    p.name(), Math.round(p.stats().getOrDefault("damageDealt", 0.0))));
    stats
        .report(id(), game)
        .ifPresent(report ->
            context
                .history()
                .ifPresent(store -> {
                  var matchId =
                      new UUID(
                          (context.random().nextLong() & 0xffffffffffff0fffL) | 0x4000L,
                          (context.random().nextLong() & 0x3fffffffffffffffL) | Long.MIN_VALUE);
                  var _ =
                      store
                          .record(matchId, report)
                          .whenComplete((_, failure) -> {
                            if (failure != null)
                              context.logger().error("Could not save duel {}", matchId, failure);
                          });
                }));
    presentation.finish(game, message, leader);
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
