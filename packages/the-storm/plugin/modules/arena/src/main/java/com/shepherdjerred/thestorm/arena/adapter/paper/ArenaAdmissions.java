package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.game.GameEvent;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.util.Optional;
import java.util.function.BooleanSupplier;
import org.bukkit.entity.Player;

/** Admission checks run before any arena takes ownership of a player's snapshot. */
final class ArenaAdmissions {
  private final Arenas arenas;
  private final SealedWorlds sealed;
  private final BooleanSupplier startupFailed;

  ArenaAdmissions(Arenas arenas, SealedWorlds sealed, BooleanSupplier startupFailed) {
    this.arenas = arenas;
    this.sealed = sealed;
    this.startupFailed = startupFailed;
  }

  Optional<String> duelRefusal(Player player) {
    var id = player.getUniqueId();
    if (arenas.watcher(id).isPresent()) return Optional.of(ArenaCopy.duelSpectatorLocked());
    if (!arenas.isReady()) {
      return Optional.of(
          startupFailed.getAsBoolean()
              ? ArenaCopy.admitStartupFailed()
              : ArenaCopy.admitStartingUp());
    }
    if (sealed.isSealed(player.getWorld())) return Optional.of(ArenaCopy.admitSealedWorld());
    var other = arenas.of(id);
    if (other.isPresent())
      return Optional.of(ArenaCopy.admitAlreadyInOther(other.orElseThrow().id()));
    return arenas
        .snapshots()
        .refusal(id)
        .map(reason ->
            switch (reason) {
              case NOT_LOADED -> ArenaCopy.admitStartingUp();
              case CLEANUP_PENDING -> ArenaCopy.duelSaving();
              case CLEANUP_STALLED -> ArenaCopy.admitCleanupStalled();
              case RESTORE_PENDING -> {
                arenas.snapshots().recoverWhileOnline(player);
                yield ArenaCopy.admitRestorePending();
              }
            });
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
          .ifPresentOrElse(
              error -> Texts.error(player, error), () -> SpectatorListener.leaveHint(player, true));
    }
  }

  /**
   * Whether {@code player} may join or watch an arena now. While their last restore is still being
   * confirmed in saved player data, {@code retry} runs again once it is.
   */
  private boolean admit(Player player, Runnable retry) {
    if (arenas.duelFor(player.getUniqueId()).isPresent()) {
      DuelTexts.error(player, ArenaCopy.duelLocked());
      return false;
    }
    if (sealed.isSealed(player.getWorld())) {
      Texts.error(player, ArenaCopy.admitSealedWorld());
      return false;
    }
    if (!arenas.isReady()) {
      Texts.error(
          player,
          startupFailed.getAsBoolean()
              ? ArenaCopy.admitStartupFailed()
              : ArenaCopy.admitStartingUp());
      return false;
    }
    var current = arenas.arenaOf(player.getUniqueId());
    if (current.isPresent()) {
      Texts.error(player, ArenaCopy.admitAlreadyInOther(current.orElseThrow()));
      return false;
    }
    var refusal = arenas.snapshots().refusal(player.getUniqueId());
    if (refusal.isEmpty()) {
      return true;
    }
    switch (refusal.orElseThrow()) {
      case NOT_LOADED -> Texts.error(player, ArenaCopy.admitStartingUp());
      case CLEANUP_PENDING -> {
        arenas
            .snapshots()
            .whenClean(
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
        arenas.snapshots().recoverWhileOnline(player);
        Texts.error(player, ArenaCopy.admitRestorePending());
      }
    }
    return false;
  }
}
