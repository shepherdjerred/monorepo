package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.RunTally;
import com.shepherdjerred.thestorm.arena.app.store.SurvivalProgress;
import java.util.Optional;
import java.util.UUID;

/** Counts a survival arena's run from what its runner already handles. */
final class SurvivalRunCount {

  private final SurvivalRunner runner;
  private final RunCounter counter;

  SurvivalRunCount(SurvivalRunner runner, ArenaRunHub runs) {
    this.runner = runner;
    this.counter =
        new RunCounter(
            runner.context(), runs, new ArenaRun.Arena(runner.id(), ArenaRun.Mode.SURVIVAL));
  }

  RunCounter counter() {
    return counter;
  }

  /** The participants went in. */
  void start() {
    counter.start(() ->
        runner.game().participants().stream()
            .map(p ->
                new RunTally.Entrant(
                    new ArenaRun.Who(p.id(), p.name(), Optional.of(SurvivalMembers.kit(p))),
                    runner.context().isHuman(p.id())))
            .toList());
  }

  /** Everyone still in the run is in for the game's current round. */
  void round() {
    var round = runner.game().round();
    runner.game().participants().forEach(p -> counter.count(tally -> tally.reached(p.id(), round)));
  }

  void downed(UUID player) {
    counter.count(tally -> tally.downed(player));
  }

  void revived(UUID player) {
    counter.count(tally -> tally.revived(player));
  }

  void died(UUID player) {
    counter.count(tally -> tally.died(player));
  }

  /** {@code player} was credited with an enemy, which paid them {@code emeralds}. */
  void bounty(UUID player, int emeralds) {
    counter.count(tally -> {
      tally.killed(player);
      if (emeralds > 0) {
        tally.emeralds(player, emeralds);
      }
    });
  }

  void credited(SurvivalProgress.Credit credit) {
    counter.count(tally -> tally.survivalXp(credit.player(), credit.xp()));
  }

  /** A run is over once nobody is left standing; anything else that stops one cut it short. */
  void end() {
    var game = runner.game();
    if (!game.debug() && (game.participants().isEmpty() || game.wiped())) {
      counter.finish(false);
    } else {
      counter.discard();
    }
  }
}
