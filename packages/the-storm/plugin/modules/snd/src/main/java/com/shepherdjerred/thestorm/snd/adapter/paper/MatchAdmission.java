package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotBook;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEffect;
import com.shepherdjerred.thestorm.snd.domain.match.MatchError;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** Admission and snapshot ownership for humans joining the match, including existing watchers. */
final class MatchAdmission {
  private final MatchRunner runner;
  private final PaperContext context;
  private final Snapshots snapshots;
  private @Nullable UUID keepingSnapshot;

  MatchAdmission(MatchRunner runner, PaperContext context, Snapshots snapshots) {
    this.runner = runner;
    this.context = context;
    this.snapshots = snapshots;
  }

  Optional<String> admit(Player player) {
    Runnable retry = () -> admit(player).ifPresent(error -> Texts.error(player, error));
    var refusal =
        admission(player)
            .or(() -> runner.streakPicker().admission(player, retry))
            .or(() -> snapshotRefusal(player, retry));
    if (refusal.isPresent()) return refusal;
    var match = runner.match().matchId();
    snapshots.capture(player, saved -> enterSaved(player, match, saved));
    return Optional.empty();
  }

  private void enterSaved(Player player, UUID match, boolean saved) {
    if (!saved) {
      if (player.isOnline()) Texts.error(player, SndCopy.lobbyAdmissionSnapshotFailed());
      return;
    }
    if (!player.isOnline()) return;
    if (!runner.match().matchId().equals(match)) {
      snapshots.restore(player);
      Texts.error(player, SndCopy.lobbyAdmissionPreparing());
      return;
    }
    var refusal = admission(player).or(() -> enterHolding(player));
    if (refusal.isPresent()) {
      snapshots.restore(player);
      Texts.error(player, refusal.orElseThrow());
    }
  }

  /** A watcher keeps the belongings already captured when they started watching. */
  Optional<String> admitWatcher(Player player, Runnable retry) {
    var refusal = admission(player).or(() -> runner.streakPicker().admission(player, retry));
    if (refusal.isPresent()) return refusal;
    return enterHolding(player);
  }

  private Optional<String> enterHolding(Player player) {
    keepingSnapshot = player.getUniqueId();
    try {
      return join(player);
    } finally {
      keepingSnapshot = null;
    }
  }

  /**
   * The match takes {@code player} in. Someone who left this match under way comes back to their
   * team, dead, to watch it out; anyone else joins. Either way they hold the same preferences.
   */
  private Optional<String> join(Player player) {
    var id = new CombatantId.Human(player.getUniqueId());
    MatchEvent event =
        RunnerRules.mayRejoin(runner.match(), player.getUniqueId())
            ? new MatchEvent.Rejoin(id)
            : new MatchEvent.Join(id, player.getName(), runner.now(), friendsOf(player));
    var refused = runner.handle(event).map(Texts::describe);
    if (refused.isEmpty() && runner.memberOf(player.getUniqueId()).isPresent()) {
      runner.streakPicker().restore(player);
      runner.picker().load(player.getUniqueId());
    }
    return refused;
  }

  /**
   * Who {@code player} is friends with, for dealing friends onto one team. Empty while the friends
   * module is off, which leaves teams to the ordinary balance.
   */
  private Set<CombatantId> friendsOf(Player player) {
    return context
        .services()
        .find(Friends.class)
        .map(friends -> friends.friendsOf(player.getUniqueId()))
        .orElseGet(Set::of)
        .stream()
        .<CombatantId>map(CombatantId.Human::new)
        .collect(Collectors.toUnmodifiableSet());
  }

  private Optional<String> admission(Player player) {
    if (!runner.ready()) {
      return Optional.of(SndCopy.lobbyAdmissionPreparing());
    }
    if (runner.memberOf(player.getUniqueId()).isPresent()) {
      return Optional.of(Texts.describe(MatchError.ALREADY_JOINED));
    }
    if (runner.showcase()) {
      return Optional.of(SndCopy.lobbyAdmissionShowcase());
    }
    return Optional.empty();
  }

  /** Retries after cleanup confirmation; recovery must precede any replacement snapshot. */
  Optional<String> snapshotRefusal(Player player, Runnable retry) {
    var pending = snapshots.refusal(player.getUniqueId());
    // A previous restore can queue admission. Never replay an in-flight capture as a restore.
    if (context.sealed().sessions().frozen(player.getUniqueId())
        && (pending.isEmpty() || pending.orElseThrow() == SnapshotBook.Refusal.RESTORE_PENDING)) {
      return Optional.of(SndCopy.spectateWatchSaving());
    }
    if (context
        .sealed()
        .sessions()
        .blocked(
            com.shepherdjerred.thestorm.core.snapshot.PlayerSessions.Mode.RWF,
            player.getUniqueId())) {
      return Optional.of(SndCopy.commandJoinArenaRestore());
    }
    return pending.map(refusal ->
        switch (refusal) {
          case NOT_LOADED -> SndCopy.lobbyAdmissionNotLoaded();
          case CLEANUP_PENDING -> {
            snapshots.whenClean(
                player.getUniqueId(),
                () -> {
                  if (player.isOnline()) retry.run();
                });
            yield SndCopy.lobbyAdmissionCleanupPending();
          }
          case CLEANUP_STALLED -> SndCopy.lobbyAdmissionCleanupStalled();
          case RESTORE_PENDING -> {
            snapshots.recoverWhileOnline(player);
            yield SndCopy.lobbyAdmissionRestorePending();
          }
        });
  }

  void applyUntilRefused(
      java.util.List<MatchEffect> effects, java.util.function.Predicate<MatchEffect> apply) {
    for (var effect : effects) {
      if (!apply.test(effect)) return;
    }
  }

  boolean afterFailure(MatchEffect effect) {
    if (!(effect instanceof MatchEffect.CaptureSnapshot capture)) return true;
    runner.handle(new MatchEvent.Leave(capture.id(), runner.now()));
    return false;
  }

  boolean mayContinue(MatchEffect effect) {
    return !(effect instanceof MatchEffect.CaptureSnapshot capture)
        || capture.id().isBot()
        || snapshots.holds(capture.id().uuid());
  }

  void capture(CombatantId id) {
    if (!(id instanceof CombatantId.Human human) || human.uuid().equals(keepingSnapshot)) return;
    throw new IllegalStateException("Human admission requires a persisted snapshot");
  }
}
