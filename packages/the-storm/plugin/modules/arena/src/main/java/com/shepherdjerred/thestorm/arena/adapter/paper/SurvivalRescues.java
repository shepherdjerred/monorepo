package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.survival.Revival;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalClass;
import com.shepherdjerred.thestorm.arena.domain.survival.Survivor;
import java.util.UUID;

/** Sneaking next to a downed teammate picks them up. Main thread only. */
final class SurvivalRescues {

  private final SurvivalRunner runner;
  private final Revival revival = new Revival();

  SurvivalRescues(SurvivalRunner runner) {
    this.runner = runner;
  }

  /** Moves every channel on, and picks up whoever has been channelled for long enough. */
  void tick() {
    for (var rescuer : runner.fighters()) {
      var id = rescuer.getUniqueId();
      var target =
          runner.online().stream()
              .filter(p ->
                  runner
                      .game()
                      .player(p.getUniqueId())
                      .filter(s -> s.status() == Survivor.Status.DOWNED)
                      .isPresent())
              .filter(p ->
                  Places.at(p).distanceSquared(Places.at(rescuer)) <= 9
                      && rescuer.hasLineOfSight(p))
              .findFirst();
      if (!rescuer.isSneaking() || target.isEmpty()) {
        revival.interrupt(id);
        continue;
      }
      var downed = target.orElseThrow();
      var seconds = runner.game().player(id).orElseThrow().role() == SurvivalClass.MEDIC ? 4 : 5;
      var complete =
          revival.channel(id, downed.getUniqueId(), runner.context().time().instant(), seconds);
      var percent =
          (int) Math.round(revival.progress(id, runner.context().time().instant(), seconds) * 100);
      runner
          .hud()
          .hint(rescuer, ArenaCopy.survivalRunnerRevivingRescuer(downed.getName(), percent), 2);
      runner
          .hud()
          .hint(downed, ArenaCopy.survivalRunnerRevivingDowned(rescuer.getName(), percent), 2);
      if (complete) {
        runner.revivePlayer(downed, 8);
        runner.boons().healing(rescuer);
        revival.interrupt(id);
        Texts.info(downed, ArenaCopy.survivalRunnerRevived());
      }
    }
  }

  void interrupt(UUID rescuer) {
    revival.interrupt(rescuer);
  }

  void reset() {
    revival.reset();
  }
}
