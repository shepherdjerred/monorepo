package com.shepherdjerred.thestorm.sndbots.domain.team;

import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.random.RandomGenerator;

/**
 * One deal of a team's slots, before its bots are assigned to them.
 *
 * @param plan the new plan, with nobody assigned yet
 * @param assignment hands the plan's slots to the living bots
 */
record TeamDeal(TeamPlan plan, RoleAssignment assignment) {

  /** The positions {@code dealer} hands out, a few of them turned to support the team's humans. */
  static TeamDeal of(
      Blackboard board,
      TeamBrain.TeamSituation situation,
      List<CombatantView> alive,
      SlotDealer dealer) {
    var team = board.team();
    var home = TeamBrain.home(situation.nav(), team, alive);
    var humans = new HashMap<CombatantId, CombatantView>();
    situation.humans(team).forEach(human -> humans.put(human.id(), human));
    var dealt = dealer.deal(board, situation, alive);
    // Whoever says what each bot does sees to the humans as well.
    var calls =
        HumanSupport.leftToOrders(dealt)
            ? List.<HumanSupport.Call>of()
            : HumanSupport.calls(board, situation, alive, home);
    var slots = HumanSupport.adapt(dealt, calls, humans);
    var previous = board.plan();
    return new TeamDeal(
        new TeamPlan(
            Optional.of(board.strategy()),
            Optional.of(home),
            Optional.empty(),
            List.of(),
            previous.push(),
            slots,
            Map.of(),
            situation.snapshot().tick(),
            Squads.deal(previous.groups(), alive, situation.members()),
            previous.pushedTick(),
            previous.posture(),
            previous.reckless()),
        new RoleAssignment(
            new TeamBrain.Dealing(previous, situation, alive, false, Set.of(), List.of()), slots));
  }

  /** The plan with its slots assigned over the full ordered distance matrix. */
  TeamPlan finish(List<float[]> distances, RandomGenerator random) {
    return new TeamPlan(
        plan.strategy(),
        plan.home(),
        plan.objective(),
        plan.lanes(),
        plan.push(),
        plan.slots(),
        assignment.finish(distances, random),
        plan.dealtTick(),
        plan.groups(),
        plan.pushedTick(),
        plan.posture(),
        plan.reckless());
  }
}
