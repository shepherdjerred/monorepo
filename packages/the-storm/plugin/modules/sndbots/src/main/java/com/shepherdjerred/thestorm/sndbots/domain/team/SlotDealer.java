package com.shepherdjerred.thestorm.sndbots.domain.team;

import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import java.util.List;

/**
 * Decides the positions a team holds when the game is not about bombs. {@link TeamBrain} still says
 * which bot takes which position; without a dealer it deals the bomb {@link Playbook}. Called on
 * worker threads, so implementations read only their arguments and safely published state.
 */
@FunctionalInterface
public interface SlotDealer {

  /**
   * One slot for each of {@code alive}, on no lane, with keys that stay the same from deal to deal
   * while the position does. {@code alive} is never empty.
   */
  List<Slot> deal(Blackboard board, TeamBrain.TeamSituation situation, List<CombatantView> alive);
}
