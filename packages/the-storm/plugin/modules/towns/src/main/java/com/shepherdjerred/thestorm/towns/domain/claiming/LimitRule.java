package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.Optional;

/** A town may hold at most as many chunks as its {@link ClaimLimits} allow. */
final class LimitRule implements ClaimRule {

  private final ClaimLimits limits;
  private final ClaimAllowance allowance;

  LimitRule(ClaimLimits limits, ClaimAllowance allowance) {
    this.limits = limits;
    this.allowance = allowance;
  }

  @Override
  public Optional<ClaimProblem> check(ClaimAttempt attempt) {
    var town = attempt.town();
    var limit = limits.maxClaims(town);
    if (attempt.map().claimCount(town.id()) < limit) {
      return Optional.empty();
    }
    if (town.isCamp()) {
      var level = town.governorLevel();
      var townLimit = allowance.forLevel(Math.max(1, level)) + town.grants().bonusChunks();
      return Optional.of(new ClaimProblem.CampLimitReached(limit, level >= 1, townLimit));
    }
    var nextLimit = 0;
    if (town.governorLevel() < Town.MAX_GOVERNOR_LEVEL && limit == allowance.maxClaims(town)) {
      var upgraded = allowance.maxClaims(town.withGovernorLevel(town.governorLevel() + 1));
      if (upgraded > limit) {
        nextLimit = upgraded;
      }
    }
    return Optional.of(new ClaimProblem.LimitReached(limit, nextLimit));
  }
}
