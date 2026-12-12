package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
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
    return of(player).map(ArenaRunner::id);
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
    return runningAt(location).isPresent();
  }

  @Override
  public int activeArenaCount() {
    return (int) runners.values().stream().filter(ArenaRunner::running).count();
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
    runners.values().forEach(runner -> runner.handle(new GameEvent.Stop()));
    publicGames.replace(PublicGameDirectory.Kind.ARENA, List.of());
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
      Texts.error(player, "Debug joins require a survival arena and an empty or matching lobby.");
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

  /**
   * Whether {@code player} may join or watch an arena now. While their last restore is still being
   * confirmed in saved player data, {@code retry} runs again once it is.
   */
  private boolean admit(Player player, Runnable retry) {
    if (sealed.isSealed(player.getWorld())) {
      Texts.error(player, "Leave the sealed world before joining an arena.");
      return false;
    }
    if (!ready) {
      Texts.error(
          player,
          startupFailed
              ? "The arena could not start. Please contact staff."
              : "The arena is still starting up; try again in a moment.");
      return false;
    }
    var current = arenaOf(player.getUniqueId());
    if (current.isPresent()) {
      Texts.error(
          player, "You are already in " + current.orElseThrow() + ". Use /arena leave first.");
      return false;
    }
    var refusal = snapshots.refusal(player.getUniqueId());
    if (refusal.isEmpty()) {
      return true;
    }
    switch (refusal.orElseThrow()) {
      case NOT_LOADED ->
          Texts.error(player, "The arena is still starting up; try again in a moment.");
      case CLEANUP_PENDING -> {
        snapshots.whenClean(
            player.getUniqueId(),
            () -> {
              if (player.isOnline()) {
                retry.run();
              }
            });
        Texts.info(
            player,
            "Your belongings from your last game are still being saved; trying again in a moment.");
      }
      case CLEANUP_STALLED ->
          Texts.error(
              player,
              "Your restored belongings could not be confirmed as saved. Reconnect to finish"
                  + " recovery.");
      case RESTORE_PENDING -> {
        snapshots.recoverWhileOnline(player);
        Texts.error(player, "Your belongings from your last game were restored first; join again.");
      }
    }
    return false;
  }
}
