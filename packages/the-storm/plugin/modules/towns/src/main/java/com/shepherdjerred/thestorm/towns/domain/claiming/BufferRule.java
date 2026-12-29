package com.shepherdjerred.thestorm.towns.domain.claiming;

import java.util.Optional;

/**
 * No claim may come within {@code buffer} chunks (on both axes) of another town's claim, so towns
 * cannot wall each other in.
 */
final class BufferRule implements ClaimRule {

  private final ClaimPolicy policy;

  BufferRule(ClaimPolicy policy) {
    this.policy = policy;
  }

  @Override
  public Optional<ClaimProblem> check(ClaimAttempt attempt) {
    var town = attempt.town().id();
    return ClaimSpacing.nearest(policy, attempt.map(), town, new ClaimSpacing.Area(attempt.chunk()))
        .filter(ClaimPlan.Neighbor::blocked)
        .map(neighbor -> new ClaimProblem.TooCloseToTown(neighbor.town(), neighbor.minimum() - 1));
  }
}
