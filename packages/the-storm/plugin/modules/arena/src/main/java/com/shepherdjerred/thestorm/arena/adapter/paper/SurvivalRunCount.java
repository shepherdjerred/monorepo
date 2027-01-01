package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.EmeraldUse;
import com.shepherdjerred.thestorm.arena.app.RunTally;
import com.shepherdjerred.thestorm.arena.app.store.SurvivalProgress;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/** Counts a survival arena's run from what its runner already handles. */
final class SurvivalRunCount {

  private final SurvivalRunner runner;
  private final RunCounter counter;
  private @Nullable UUID lastOut;

  SurvivalRunCount(SurvivalRunner runner, ArenaRunHub runs) {
    this.runner = runner;
    this.counter =
        new RunCounter(
            runner.context(), runs, new ArenaRun.Arena(runner.id(), ArenaRun.Mode.SURVIVAL));
  }

  RunCounter counter() {
    return counter;
  }

  /** The participants went in for the run {@code id}. */
  void start(UUID id) {
    lastOut = null;
    counter.start(
        id,
        () ->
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

  void downed(UUID player, String cause) {
    counter.count(tally -> tally.downed(player, cause));
  }

  void revived(UUID player) {
    counter.count(tally -> tally.revived(player));
  }

  void died(UUID player) {
    counter.count(tally -> tally.died(player));
  }

  /** {@code player} is about to be out of the arena, dead or not. */
  void out(UUID player) {
    lastOut = player;
  }

  /** {@code player} paid {@code price} for something; only its emeralds count. */
  void bought(UUID player, EmeraldUse use, Map<String, Integer> price) {
    var emeralds = price.getOrDefault("EMERALD", 0);
    if (emeralds > 0) {
      counter.count(tally -> tally.bought(player, use, emeralds));
    }
  }

  void opened(String district) {
    counter.count(tally -> tally.opened(district));
  }

  void talent(UUID player) {
    counter.count(tally -> tally.talent(player));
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
    var empty = game.participants().isEmpty();
    if (!game.debug() && (empty || game.wiped())) {
      // A death can also empty the arena: the last one out was then dead, not leaving.
      var left = empty && (lastOut == null || !counter.dead(lastOut));
      counter.finish(left ? ArenaRun.Ending.LEFT : ArenaRun.Ending.FALLEN);
    } else {
      counter.discard();
    }
  }
}
