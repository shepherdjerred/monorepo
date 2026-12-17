package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.snd.domain.combatant.CombatantId;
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
    return refusal.isPresent() ? refusal : join(player);
  }

  /** A watcher keeps the belongings already captured when they started watching. */
  Optional<String> admitWatcher(Player player, Runnable retry) {
    var refusal = admission(player).or(() -> runner.streakPicker().admission(player, retry));
    if (refusal.isPresent()) return refusal;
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
    if (refused.isEmpty()) {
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
      return Optional.of("The match is still being prepared; try again in a moment.");
    }
    if (runner.memberOf(player.getUniqueId()).isPresent()) {
      return Optional.of(Texts.describe(MatchError.ALREADY_JOINED));
    }
    if (runner.showcase()) {
      return Optional.of("This match is a bot showcase; watch it with /snd spectate.");
    }
    return Optional.empty();
  }

  /** Retries after cleanup confirmation; recovery must precede any replacement snapshot. */
  Optional<String> snapshotRefusal(Player player, Runnable retry) {
    return snapshots
        .refusal(player.getUniqueId())
        .map(refusal ->
            switch (refusal) {
              case NOT_LOADED -> "The match is still starting up; try again in a moment.";
              case CLEANUP_PENDING -> {
                snapshots.whenClean(
                    player.getUniqueId(),
                    () -> {
                      if (player.isOnline()) retry.run();
                    });
                yield "Your belongings from your last match are still being saved; trying again in a moment.";
              }
              case CLEANUP_STALLED ->
                  "Your restored belongings could not be confirmed as saved. Reconnect to finish recovery.";
              case RESTORE_PENDING -> {
                snapshots.recoverWhileOnline(player);
                yield "Your belongings from your last match were restored first; try again.";
              }
            });
  }

  void capture(CombatantId id) {
    if (!(id instanceof CombatantId.Human human) || human.uuid().equals(keepingSnapshot)) return;
    var player = context.server().getPlayer(human.uuid());
    if (player == null) {
      runner.handle(new MatchEvent.Leave(id, runner.now()));
      return;
    }
    snapshots.capture(
        player,
        stored -> {
          if (!stored) {
            Texts.error(player, "Your belongings could not be saved, so you were not let in.");
            runner.handle(new MatchEvent.Leave(id, runner.now()));
          }
        });
  }
}
