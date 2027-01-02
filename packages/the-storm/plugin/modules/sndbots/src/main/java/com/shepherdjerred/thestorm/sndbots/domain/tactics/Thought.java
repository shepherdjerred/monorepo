package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.RouteResult;
import com.shepherdjerred.thestorm.sndbots.domain.record.DecisionTrace;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamNote;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;

/**
 * The outcome of one think: the next state, the decision for the body, the trace, and what the bot
 * tells its team (its cover claim, its target and its path).
 */
public record Thought(TacticsState state, Decision decision, DecisionTrace trace, TeamNote note) {

  /** The same thought, carried out as {@code led}. */
  public Thought withDecision(Decision led) {
    return led.equals(decision) ? this : new Thought(state, led, trace, note);
  }

  /** The same thought, had at {@code tick}, with nothing leading to {@code goal}. */
  public Thought cutOff(Vec3 goal, long tick) {
    return new Thought(
        state.cutOff(goal, tick), decision, trace.failing(RouteResult.Problem.DISCONNECTED), note);
  }
}
