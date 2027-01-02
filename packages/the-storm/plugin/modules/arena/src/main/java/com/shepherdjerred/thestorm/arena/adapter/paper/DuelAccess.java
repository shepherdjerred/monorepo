package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Phase;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.jspecify.annotations.Nullable;

/** Admission and combat predicates shared by court listeners and the player session service. */
abstract class DuelAccess {
  final DuelCourt court;
  final DuelPlayers players;
  @Nullable Duel match;

  DuelAccess(PaperContext context, DuelCourt court, DuelGear gear, DuelMatches matches) {
    this.court = court;
    players = new DuelPlayers(context, court, gear, matches);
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

  boolean viewing(UUID id) {
    return match != null
        && match.contains(id)
        && match.phase() != Phase.LOBBY
        && match.phase() != Phase.PREPARING
        && players.life(id) == 0;
  }

  boolean runningAt(Location location) {
    return running() && court.contains(location);
  }

  boolean entering(UUID id, Location destination) {
    return players.entering(id, destination);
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
}
