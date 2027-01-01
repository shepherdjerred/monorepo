package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.game.GameEvent;
import com.shepherdjerred.thestorm.arena.domain.game.Member;
import com.shepherdjerred.thestorm.core.status.PublicGameDirectory;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/** Every arena's runner, and who is in which. Main thread only. */
public final class Arenas implements ArenaPresence {

  private final Map<String, ArenaRunner> runners;
  private final Snapshots snapshots;
  private final PublicGameDirectory publicGames;
  private final SealedWorlds sealed;
  private Optional<DuelMatches> duels = Optional.empty();
  private boolean ready;
  private boolean startupFailed;

  Arenas(List<ArenaRunner> runners, Snapshots snapshots) {
    this(runners, snapshots, new PublicGameDirectory(), new SealedWorlds());
  }

  Arenas(List<ArenaRunner> runners, Snapshots snapshots, PublicGameDirectory publicGames) {
    this(runners, snapshots, publicGames, new SealedWorlds());
  }

  Arenas(
      List<ArenaRunner> runners,
      Snapshots snapshots,
      PublicGameDirectory publicGames,
      SealedWorlds sealed) {
    var byId = new TreeMap<String, ArenaRunner>();
    runners.forEach(runner -> byId.put(runner.id(), runner));
    this.runners = byId;
    this.snapshots = snapshots;
    this.publicGames = publicGames;
    this.sealed = sealed;
  }

  @Override
  public Optional<String> arenaOf(UUID player) {
    return watcher(player)
        .map(watch -> watch.court().id())
        .or(() -> duelFor(player).filter(Duels::running).map(Duels::id))
        .or(() -> of(player).map(ArenaRunner::id));
  }

  Optional<DuelSpectators.Watch> watcher(UUID player) {
    return duels.flatMap(matches -> matches.spectators().watch(player));
  }

  void attach(DuelMatches matches) {
    duels = Optional.of(matches);
  }

  private Optional<Duels> duelFor(UUID player) {
    return duels.flatMap(matches -> matches.forPlayer(player));
  }

  @Override
  public Optional<Duel> duel(UUID player) {
    return duelFor(player).flatMap(match -> match.session(player));
  }

  @Override
  public boolean canHit(UUID attacker, UUID victim) {
    return duelFor(attacker).filter(match -> match.canHit(attacker, victim)).isPresent();
  }

  @Override
  public boolean allies(UUID player, UUID other) {
    return duelFor(player).filter(match -> match.allies(player, other)).isPresent();
  }

  Optional<String> duelRefusal(Player player) {
    var id = player.getUniqueId();
    if (watcher(id).isPresent()) return Optional.of(ArenaCopy.duelSpectatorLocked());
    if (!isReady()) {
      return Optional.of(
          startupFailed ? ArenaCopy.admitStartupFailed() : ArenaCopy.admitStartingUp());
    }
    if (sealed.isSealed(player.getWorld())) return Optional.of(ArenaCopy.admitSealedWorld());
    var other = of(id);
    if (other.isPresent())
      return Optional.of(ArenaCopy.admitAlreadyInOther(other.orElseThrow().id()));
    return snapshots
        .refusal(id)
        .map(reason ->
            switch (reason) {
              case NOT_LOADED -> ArenaCopy.admitStartingUp();
              case CLEANUP_PENDING -> ArenaCopy.duelSaving();
              case CLEANUP_STALLED -> ArenaCopy.admitCleanupStalled();
              case RESTORE_PENDING -> {
                snapshots.recoverWhileOnline(player);
                yield ArenaCopy.admitRestorePending();
              }
            });
  }

  boolean dueling(UUID player) {
    return duels.isPresent() && duels.orElseThrow().active(player);
  }

  boolean leaveDuel(Player player) {
    if (duels.filter(matches -> matches.spectators().leave(player.getUniqueId())).isPresent()) {
      Texts.info(player, ArenaCopy.duelLeft());
      return true;
    }
    return duelFor(player.getUniqueId())
        .map(d -> {
          d.leave(player);
          return true;
        })
        .orElse(false);
  }

  Snapshots snapshots() {
    return snapshots;
  }

  Optional<ArenaRunner> byId(String id) {
    return Optional.ofNullable(runners.get(id));
  }

  /** The arena {@code player} is in. */
  Optional<ArenaRunner> of(UUID player) {
    return runners.values().stream()
        .filter(runner -> runner.member(player).isPresent())
        .findFirst();
  }

  @Override
  public boolean isGameRunningAt(Location location) {
    return runningAt(location).isPresent() || duels.filter(d -> d.runningAt(location)).isPresent();
  }

  @Override
  public int activeArenaCount() {
    return (int) runners.values().stream().filter(ArenaRunner::running).count()
        + duels
            .map(matches -> (int) matches.all().stream().filter(Duels::running).count())
            .orElse(0);
  }

  /** The arena whose region contains {@code location}. */
  Optional<ArenaRunner> at(Location location) {
    return runners.values().stream()
        .filter(runner -> runner.world().contains(location))
        .findFirst();
  }

  /** The arena whose region contains {@code location}, if a game is under way there. */
  Optional<ArenaRunner> runningAt(Location location) {
    return at(location).filter(runner -> runner.running());
  }

  /** The arena {@code player} is in, once their snapshot is stored (not while still joining). */
  Optional<ArenaRunner> arrived(UUID player) {
    return of(player).filter(runner -> !isPending(runner, player));
  }

  /** Whether {@code player} is still joining an arena: frozen until their snapshot is stored. */
  boolean joining(UUID player) {
    return of(player).filter(runner -> isPending(runner, player)).isPresent();
  }

  private static boolean isPending(ArenaRunner runner, UUID player) {
    return runner.member(player).filter(Member.Pending.class::isInstance).isPresent();
  }

  Collection<ArenaRunner> all() {
    return List.copyOf(runners.values());
  }

  Collection<String> ids() {
    return List.copyOf(runners.keySet());
  }

  void ready() {
    ready = true;
  }

  boolean isReady() {
    return ready && !startupFailed;
  }

  void startupFailed() {
    startupFailed = true;
  }

  void tick() {
    if (ready) {
      duels.ifPresent(DuelMatches::tick);
      runners.values().forEach(ArenaRunner::tick);
      publicGames.replace(
          PublicGameDirectory.Kind.ARENA,
          runners.values().stream()
              .map(ArenaRunner::publicGame)
              .flatMap(Optional::stream)
              .toList());
    } else {
      publicGames.replace(PublicGameDirectory.Kind.ARENA, List.of());
    }
  }

  /** Stops every game and restores everyone: the plugin is shutting down. */
  void stopAll() {
    duels.ifPresent(DuelMatches::stop);
    runners.values().forEach(runner -> runner.handle(new GameEvent.Stop()));
    publicGames.replace(PublicGameDirectory.Kind.ARENA, List.of());
  }

  void depart(Player player, java.util.function.Consumer<Boolean> done) {
    var id = player.getUniqueId();
    if (watcher(id).isPresent() || watchingMobArena(id).isPresent()) {
      done.accept(false);
      return;
    }
    var active = of(id);
    if (active.isPresent()
        && (player.isDead() || active.orElseThrow().handle(new GameEvent.Leave(id)).isPresent())) {
      done.accept(false);
      return;
    }
    if (snapshots
        .refusal(id)
        .filter(reason ->
            reason
                == com.shepherdjerred.thestorm.core.snapshot.SnapshotBook.Refusal.CLEANUP_PENDING)
        .isPresent()) {
      snapshots.whenClean(
          id,
          () ->
              done.accept(
                  player.isOnline() && of(id).isEmpty() && snapshots.refusal(id).isEmpty()));
      return;
    }
    done.accept(of(id).isEmpty() && snapshots.refusal(id).isEmpty());
  }

  /** {@code player}'s account was reset: no run still under way may name them. */
  void forget(UUID player) {
    duels.ifPresent(d -> d.withdraw(player));
    runners.values().forEach(runner -> runner.counter().forget(player));
  }

  /** {@code player} asks to play in {@code runner}'s arena. */
  void join(Player player, ArenaRunner runner) {
    if (admit(player, () -> join(player, runner))) {
      runner
          .handle(new GameEvent.Join(player.getUniqueId(), player.getName()))
          .ifPresent(error -> Texts.error(player, error));
    }
  }

  void joinDebug(Player player, ArenaRunner runner, int round) {
    if (!admit(player, () -> joinDebug(player, runner, round))) return;
    if (!(runner instanceof SurvivalRunner survival) || !survival.game().debugStart(round)) {
      Texts.error(player, ArenaCopy.adminDebugJoinRequirements());
      return;
    }
    runner
        .handle(new GameEvent.Join(player.getUniqueId(), player.getName()))
        .ifPresent(error -> Texts.error(player, error));
  }

  /** {@code player} asks to watch {@code runner}'s arena. */
  void spectate(Player player, ArenaRunner runner) {
    if (admit(player, () -> spectate(player, runner))) {
      runner
          .handle(new GameEvent.Spectate(player.getUniqueId(), player.getName()))
          .ifPresent(error -> Texts.error(player, error));
    }
  }

  Optional<ArenaRunner> watchingMobArena(UUID id) {
    return of(id)
        .filter(runner -> runner.member(id).filter(Member.Watcher.class::isInstance).isPresent());
  }

  /**
   * Whether {@code player} may join or watch an arena now. While their last restore is still being
   * confirmed in saved player data, {@code retry} runs again once it is.
   */
  private boolean admit(Player player, Runnable retry) {
    if (duelFor(player.getUniqueId()).isPresent()) {
      Texts.error(player, ArenaCopy.duelLocked());
      return false;
    }
    if (sealed.isSealed(player.getWorld())) {
      Texts.error(player, ArenaCopy.admitSealedWorld());
      return false;
    }
    if (!isReady()) {
      Texts.error(
          player, startupFailed ? ArenaCopy.admitStartupFailed() : ArenaCopy.admitStartingUp());
      return false;
    }
    var current = arenaOf(player.getUniqueId());
    if (current.isPresent()) {
      Texts.error(player, ArenaCopy.admitAlreadyInOther(current.orElseThrow()));
      return false;
    }
    var refusal = snapshots.refusal(player.getUniqueId());
    if (refusal.isEmpty()) {
      return true;
    }
    switch (refusal.orElseThrow()) {
      case NOT_LOADED -> Texts.error(player, ArenaCopy.admitStartingUp());
      case CLEANUP_PENDING -> {
        snapshots.whenClean(
            player.getUniqueId(),
            () -> {
              if (player.isOnline()) {
                retry.run();
              }
            });
        Texts.info(player, ArenaCopy.admitCleanupPending());
      }
      case CLEANUP_STALLED -> Texts.error(player, ArenaCopy.admitCleanupStalled());
      case RESTORE_PENDING -> {
        snapshots.recoverWhileOnline(player);
        Texts.error(player, ArenaCopy.admitRestorePending());
      }
    }
    return false;
  }
}
