package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaNotification;
import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.RunTally;
import com.shepherdjerred.thestorm.arena.domain.game.ArenaGame;
import com.shepherdjerred.thestorm.arena.domain.game.GameEffect;
import com.shepherdjerred.thestorm.arena.domain.game.GameEvent;
import com.shepherdjerred.thestorm.arena.domain.game.Member;
import com.shepherdjerred.thestorm.arena.domain.game.NoticeKind;
import java.util.Optional;
import java.util.UUID;

/** Counts a classic arena's run from the game's own transitions. */
final class ColosseumRunCount {

  private final PaperContext context;
  private final RunCounter counter;

  ColosseumRunCount(PaperContext context, ArenaRunHub runs, String arenaId) {
    this.context = context;
    this.counter =
        new RunCounter(context, runs, new ArenaRun.Arena(arenaId, ArenaRun.Mode.CLASSIC));
  }

  RunCounter counter() {
    return counter;
  }

  /** {@code game}'s fighters went in. */
  void start(ArenaGame game) {
    var random = context.random();
    counter.start(
        new UUID(random.nextLong(), random.nextLong()),
        () ->
            game.fighters().stream()
                .map(fighter ->
                    new RunTally.Entrant(
                        new ArenaRun.Who(fighter.id(), fighter.name(), Optional.of(fighter.kit())),
                        context.isHuman(fighter.id())))
                .toList());
  }

  void reached(GameEffect.RecordBestWave record) {
    counter.count(tally -> tally.reached(record.player(), record.wave()));
  }

  /** Counts a fighter's death, and the run's end; a stopped run did not finish. */
  void accept(ArenaNotification notification) {
    context.guarded("counting an arena run", () -> count(notification));
  }

  private void count(ArenaNotification notification) {
    var before = notification.before();
    if (notification.event() instanceof GameEvent.Died(var player)
        && before.member(player).filter(Member.Fighter.class::isInstance).isPresent()) {
      counter.count(tally -> tally.died(player));
    }
    if (!before.phase().running() || notification.after().phase().running()) {
      return;
    }
    if (notification.event() instanceof GameEvent.Stop) {
      counter.discard();
    } else {
      counter.finish(
          notification.milestones().stream()
                  .anyMatch(milestone -> milestone.kind().equals(NoticeKind.VICTORY.name()))
              ? ArenaRun.Ending.WON
              : ArenaRun.Ending.FALLEN);
    }
  }
}
