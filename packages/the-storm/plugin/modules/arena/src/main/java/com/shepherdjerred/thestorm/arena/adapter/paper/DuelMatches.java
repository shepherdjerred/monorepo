package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.core.players.Humans;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;

/** Routes events by court. Membership lives only in the main-thread rosters, including lobbies. */
final class DuelMatches {
  private final PaperContext context;
  private final Arenas arenas;
  private final List<DuelCourt> courts;
  private final List<Duels> matches;
  private final DuelSpectators spectators;
  private long life;
  private java.time.Instant nextSweep = java.time.Instant.MIN;

  DuelMatches(PaperContext context, Arenas arenas, List<DuelCourt> courts, DuelGear gear) {
    this.context = context;
    this.arenas = arenas;
    spectators = new DuelSpectators(this);
    this.courts = List.copyOf(courts);
    matches = courts.stream().map(court -> new Duels(context, court, gear, this)).toList();
    // Validate every site before granting any PvP consent.
    var bound = 0;
    try {
      for (var match : matches) {
        courts.get(bound).bind(match);
        bound++;
      }
    } catch (IllegalStateException error) {
      matches.subList(0, bound).forEach(Duels::stop);
      throw error;
    }
  }

  Snapshots snapshots() {
    return arenas.snapshots();
  }

  DuelSpectators spectators() {
    return spectators;
  }

  boolean watching(UUID id) {
    return spectators.watch(id).isPresent();
  }

  List<Duels> all() {
    return matches;
  }

  Optional<Duels> byId(String id) {
    return matches.stream().filter(match -> match.id().equals(id)).findFirst();
  }

  Optional<Duels> forPlayer(UUID id) {
    for (var match : matches) {
      if (match.enrolled(id)) return Optional.of(match);
    }
    return Optional.empty();
  }

  Optional<Duels> forShot(Projectile shot) {
    return matches.stream().filter(match -> match.shots().owns(shot)).findFirst();
  }

  boolean admit(Duels court, Player player) {
    var id = player.getUniqueId();
    if (forPlayer(id).filter(other -> !other.id().equals(court.id())).isPresent()) {
      DuelTexts.error(player, ArenaCopy.duelLocked());
      return false;
    }
    var refusal = arenas.admissions().duelRefusal(player);
    if (refusal.isPresent()) {
      DuelTexts.error(player, refusal.orElseThrow());
      return false;
    }
    // The return location cannot be on a floor that may be in use when the player leaves.
    var home = Places.at(player);
    if (player.isOnline()
        && Humans.isHuman(player)
        && !player.isDead()
        && player.getGameMode() == GameMode.SURVIVAL
        && !player.isInsideVehicle()
        && player.getPassengers().isEmpty()
        && courts.stream().noneMatch(site -> site.contains(home))
        && !context.spellPending(id)) return true;
    DuelTexts.error(player, ArenaCopy.duelIneligible());
    return false;
  }

  /** Spell effects and skill cooldowns must expire even when a player changes courts. */
  long nextLife() {
    return ++life;
  }

  boolean active(UUID id) {
    return watching(id) || forPlayer(id).filter(Duels::running).isPresent();
  }

  boolean fighting(UUID id) {
    return forPlayer(id).filter(match -> match.fighting(id)).isPresent();
  }

  boolean running() {
    for (var match : matches) {
      if (match.running()) return true;
    }
    return false;
  }

  boolean runningAt(Location location) {
    for (var match : matches) {
      if (match.runningAt(location)) return true;
    }
    return false;
  }

  void withdraw(UUID player) {
    spectators.leave(player);
    forPlayer(player).ifPresent(match -> match.withdraw(player));
  }

  void tick() {
    var now = context.time().instant();
    if (!now.isBefore(nextSweep)) {
      nextSweep = now.plusSeconds(5);
      for (var court : courts)
        context.guarded("clearing " + court.id(), court::clearAmbientEnemies);
    }
    matches.forEach(Duels::tick);
  }

  void stop() {
    for (var match : matches) context.guarded("stopping " + match.id(), match::stop);
  }
}
