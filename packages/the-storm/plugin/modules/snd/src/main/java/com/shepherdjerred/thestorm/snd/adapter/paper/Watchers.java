package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.snapshot.PlayerStates;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotKeeper;
import com.shepherdjerred.thestorm.snd.app.MatchNotification;
import com.shepherdjerred.thestorm.snd.app.SealedParticipants;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;
import java.time.Duration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.bukkit.GameMode;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.permissions.PermissionAttachment;
import org.jspecify.annotations.Nullable;

/**
 * Players watching the match without playing it. Watching snapshots the player through the same
 * crash-safe keeper members use (under {@link Snapshots#WATCH_SCOPE}), then puts them in spectator
 * mode at the map's spectator point with the match board. Watchers are never members: the match,
 * its humans rule and its payouts never see them. They stay through every phase, move to each new
 * map's spectator point, and are restored on {@code /snd leave}, on quitting and when the module
 * stops; a crash's snapshot comes back on their next login, as a member's does. Main thread only.
 */
final class Watchers {

  /**
   * Multiverse's one-tick {@code enforce-gamemode} turns a watcher into survival, which makes
   * follow a no-op. These nodes are the proven bypass for the RWF world and its lobby.
   */
  private static final List<String> GAMEMODE_BYPASS =
      List.of("mv.bypass.gamemode.rwf", "mv.bypass.gamemode.rwf_lobby");

  private final MatchRunner runner;
  private final Snapshots snapshots;
  private final Scoreboards boards;
  private final PaperContext context;
  private final Set<UUID> watching = new LinkedHashSet<>();
  private final Set<UUID> saving = new HashSet<>();
  private final Set<UUID> joining = new LinkedHashSet<>();
  private final Set<UUID> nextGame = new LinkedHashSet<>();
  private final Map<UUID, Object> admissions = new HashMap<>();
  private final Map<UUID, PermissionAttachment> spectatorBypass = new HashMap<>();
  private final Map<UUID, Cancellable> spectatorReassert = new HashMap<>();

  Watchers(MatchRunner runner, Snapshots snapshots, Scoreboards boards, PaperContext context) {
    this.runner = runner;
    this.snapshots = snapshots;
    this.boards = boards;
    this.context = context;
  }

  boolean watching(UUID player) {
    return watching.contains(player);
  }

  /** Creative and other sealed worlds stay out. The lobby and maps may still play. */
  private boolean outside(Player player) {
    var world = player.getWorld();
    return SealedParticipants.blocked(context.sealed().isSealed(world), context.ours(world));
  }

  int count() {
    return watching.size();
  }

  /** Who is watching now, in the order they started. */
  List<UUID> watchers() {
    return List.copyOf(watching);
  }

  /** {@code /snd spectate}: start watching, or return why not. */
  Optional<String> watch(Player player) {
    return watch(player, false);
  }

  private Optional<String> watch(Player player, boolean joinNext) {
    if (outside(player)) {
      return Optional.of(SndCopy.spectateWatchSealedWorld());
    }
    var id = player.getUniqueId();
    var member = runner.memberOf(id);
    if (member.isPresent()) {
      var fallen = runner.live() && !member.orElseThrow().alive();
      return Optional.of(
          fallen && runner.features().restart()
              ? Texts.OUT_OF_MATCH
              : SndCopy.spectateWatchInMatch());
    }
    if (saving.contains(id)) return Optional.of(SndCopy.spectateWatchSaving());
    if (watching.contains(id)) {
      unfollow(player);
      runner.move(player, runner.watchPoint());
      holdSpectator(player);
      Texts.info(player, SndCopy.spectateWatchBackPoint());
      return Optional.empty();
    }
    var refusal =
        runner.snapshotRefusal(
            player, () -> watch(player, joinNext).ifPresent(error -> Texts.error(player, error)));
    if (refusal.isPresent()) {
      return refusal;
    }
    runner.streakPicker().suspendAdmission(id);
    saving.add(id);
    snapshots.capture(player, Snapshots.WATCH_SCOPE, stored -> stored(player, stored, joinNext));
    return Optional.empty();
  }

  private void stored(Player player, boolean stored, boolean joinNext) {
    var id = player.getUniqueId();
    saving.remove(id);
    if (!player.isOnline()) return;
    if (!stored) {
      Texts.error(player, SndCopy.spectateWatchSnapshotFailed());
      return;
    }
    watching.add(id);
    context.activity().joined(id);
    boolean entered = false;
    try {
      PlayerStates.wipe(player, GameMode.SPECTATOR);
      runner.move(player, runner.watchPoint());
      holdSpectator(player);
      if (player.getGameMode() != GameMode.SPECTATOR) return;
      boards.show(player);
      entered = true;
    } finally {
      if (!entered && watching.contains(id)) restore(player);
    }
    Texts.info(player, SndCopy.spectateWatchStarted());
    if (joinNext) {
      joining.add(id);
      // The next lobby may have opened while the watcher's snapshot was being saved.
      if (!runner.underWay()) join(player).ifPresent(message -> Texts.error(player, message));
    }
  }

  /** {@code /snd join} from a watcher: they become a member under the snapshot they hold. */
  Optional<String> join(Player player) {
    var id = player.getUniqueId();
    if (!watching.contains(id)) return Optional.of(SndCopy.spectateWatchNoLonger());
    if (saving.contains(id)) {
      return Optional.of(SndCopy.spectateWatchSaving());
    }
    var target = player.getSpectatorTarget();
    unfollow(player);
    var attempt = admissions.computeIfAbsent(id, _ -> new Object());
    var refusal = runner.admitWatcher(player, () -> retry(player, attempt));
    if (runner.memberOf(id).isPresent()) {
      watching.remove(id);
      joining.remove(id);
      admissions.remove(id);
      releaseSpectator(id, player);
    } else if (target != null) {
      follow(player, target);
    }
    return refusal;
  }

  /**
   * {@code /snd join} from a watcher who left this match under way: they go back to their team,
   * dead, under the snapshot taken when they started watching, and stop watching.
   */
  Optional<String> rejoin(Player player) {
    var id = player.getUniqueId();
    if (!watching.contains(id)) return Optional.of("You are no longer watching this match.");
    if (saving.contains(id)) {
      return Optional.of("Your belongings are still being saved; try again in a moment.");
    }
    var attempt = admissions.computeIfAbsent(id, _ -> new Object());
    unfollow(player);
    var refusal =
        runner.admitWatcher(
            player,
            () -> {
              if (player.isOnline() && watching.contains(id) && attempt.equals(admissions.get(id)))
                rejoin(player).ifPresent(message -> Texts.error(player, message));
            });
    if (runner.memberOf(id).isPresent()) {
      watching.remove(id);
      joining.remove(id);
      admissions.remove(id);
      releaseSpectator(id, player);
    }
    return refusal;
  }

  /** Async preferences may only resume the watcher session that requested admission. */
  private void retry(Player player, Object attempt) {
    var id = player.getUniqueId();
    if (player.isOnline() && watching.contains(id) && attempt.equals(admissions.get(id)))
      join(player).ifPresent(message -> Texts.error(player, message));
  }

  /** {@code /snd leave} from a watcher: false if {@code player} is not watching. */
  boolean leave(Player player) {
    if (!watching.contains(player.getUniqueId())) {
      return false;
    }
    restore(player);
    return true;
  }

  /** The watcher quit: they are restored before the server saves them. */
  void quit(Player player) {
    if (watching.contains(player.getUniqueId())) {
      restore(player);
    }
  }

  /** The module is stopping: every watcher still online goes back. */
  void stop() {
    for (var id : List.copyOf(watching)) {
      var player = context.server().getPlayer(id);
      if (player == null) {
        watching.remove(id);
        releaseSpectator(id, null);
        context.activity().left(id);
      } else {
        restore(player);
      }
    }
    joining.clear();
    admissions.clear();
  }

  private void restore(Player player) {
    var id = player.getUniqueId();
    joining.remove(id);
    admissions.remove(id);
    runner.streakPicker().forget(id);
    context.activity().left(id);
    watching.remove(id);
    releaseSpectator(id, player);
    unfollow(player);
    boards.hide(player);
    if (snapshots.restore(player) == SnapshotKeeper.Outcome.NOTHING) {
      throw new IllegalStateException(player.getName() + " was watching without a snapshot");
    }
  }

  /** {@code /snd spectate next}: follow the next fighter after the one followed now. */
  Optional<String> next(Player player) {
    if (!watching.contains(player.getUniqueId())) {
      return Optional.of(SndCopy.spectateNotWatching());
    }
    var fighters = runner.followable();
    if (fighters.isEmpty()) {
      return Optional.of(SndCopy.spectateNobodyToFollow());
    }
    var following = player.getSpectatorTarget();
    var index = -1;
    for (var i = 0; following != null && i < fighters.size(); i++) {
      if (fighters.get(i).getUniqueId().equals(following.getUniqueId())) {
        index = i;
      }
    }
    var next = fighters.get((index + 1) % fighters.size());
    runner.move(player, Places.at(next));
    follow(player, next);
    Texts.info(player, SndCopy.spectateFollowing(next.getName()));
    return Optional.empty();
  }

  /**
   * {@code /snd join} while a match is under way: the player watches it now and joins the next one
   * as its lobby opens.
   */
  Optional<String> watchThenJoin(Player player) {
    if (!watching.contains(player.getUniqueId())) return watch(player, true);
    joining.add(player.getUniqueId());
    return Optional.empty();
  }

  /**
   * A fallen member asked to play the next game: they join its lobby as it opens, unless they are
   * carried into it anyway.
   */
  void queueForNext(Player player) {
    if (outside(player)) {
      Texts.error(player, SndCopy.spectateNextGameSealedWorld());
      return;
    }
    if (nextGame.add(player.getUniqueId())) {
      Texts.info(player, SndCopy.spectateNextGameQueued());
    }
  }

  /** The fallen who asked for the next game join its lobby, unless they were carried into it. */
  private void admitQueued() {
    for (var id : List.copyOf(nextGame)) {
      var player = context.server().getPlayer(id);
      if (player != null && outside(player)) {
        continue;
      }
      nextGame.remove(id);
      if (player != null && runner.memberOf(id).isEmpty() && !watching.contains(id)) {
        runner.admit(player).ifPresent(message -> Texts.error(player, message));
      }
    }
  }

  /**
   * The chosen map is ready: every watcher moves to its spectator point. A new lobby opened its
   * vote: watchers waiting for the next match join it.
   */
  void onTransition(MatchNotification notification) {
    if (notification.event() instanceof MatchEvent.BallotOpened
        && notification.after().phase() == MatchSnapshot.PhaseKind.LOBBY) {
      admitQueued();
      for (var id : List.copyOf(joining)) {
        var player = context.server().getPlayer(id);
        if (player != null && watching.contains(id)) {
          join(player).ifPresent(message -> Texts.error(player, message));
        } else {
          joining.remove(id);
          admissions.remove(id);
        }
      }
      return;
    }
    if (!(notification.event() instanceof MatchEvent.MapReady)) {
      return;
    }
    for (var id : watching) {
      var player = context.server().getPlayer(id);
      if (player != null) {
        unfollow(player);
        runner.move(player, runner.watchPoint());
        holdSpectator(player);
      }
    }
  }

  /**
   * Grant the Multiverse bypass for this watch and put the player back in spectator on the next
   * ticks. {@code enforce-gamemode} runs one tick after the world change, including a later map
   * move, so the correction repeats until the watch ends.
   */
  private void holdSpectator(Player player) {
    var id = player.getUniqueId();
    var attachment = spectatorBypass.get(id);
    if (attachment == null) {
      attachment = player.addAttachment(context.plugin());
      for (var node : GAMEMODE_BYPASS) {
        attachment.setPermission(node, true);
      }
      spectatorBypass.put(id, attachment);
    }
    player.setGameMode(GameMode.SPECTATOR);
    reassertSpectator(id);
  }

  private void reassertSpectator(UUID id) {
    var previous = spectatorReassert.remove(id);
    if (previous != null) previous.cancel();
    if (!watching.contains(id)) return;
    var task =
        context
            .scheduler()
            .runOnMainThreadLater(
                Duration.ofMillis(50),
                () -> {
                  spectatorReassert.remove(id);
                  if (!watching.contains(id)) return;
                  var online = context.server().getPlayer(id);
                  if (online == null || !online.isOnline()) return;
                  if (online.getGameMode() != GameMode.SPECTATOR) {
                    online.setGameMode(GameMode.SPECTATOR);
                  }
                  reassertSpectator(id);
                });
    spectatorReassert.put(id, task);
  }

  /** Drop the bypass before a snapshot restore, so it cannot fight the returned gamemode. */
  private void releaseSpectator(UUID id, @Nullable Player player) {
    var task = spectatorReassert.remove(id);
    if (task != null) task.cancel();
    var attachment = spectatorBypass.remove(id);
    if (attachment != null && player != null) player.removeAttachment(attachment);
  }

  /** The server only lets a player in spectator mode follow (or stop following) anyone. */
  private static void follow(Player player, Entity target) {
    if (player.getGameMode() == GameMode.SPECTATOR) {
      player.setSpectatorTarget(target);
    }
  }

  private static void unfollow(Player player) {
    if (player.getGameMode() == GameMode.SPECTATOR) {
      player.setSpectatorTarget(null);
    }
  }
}
