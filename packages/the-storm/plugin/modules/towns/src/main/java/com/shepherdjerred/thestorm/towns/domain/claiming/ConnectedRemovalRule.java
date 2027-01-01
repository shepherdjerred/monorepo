package com.shepherdjerred.thestorm.towns.domain.claiming;

import java.util.Optional;
import java.util.Set;

/** Removing a bridge must not split a town's edge-connected land. */
final class ConnectedRemovalRule implements ClaimRule {

  @Override
  public Optional<ClaimProblem> check(ClaimAttempt attempt) {
    var map = attempt.map();
    var town = attempt.town().id();
    if (map.claimAt(attempt.chunk()).filter(claim -> claim.townId().equals(town)).isEmpty()) {
      return Optional.empty();
    }
    return ClaimRemoval.check(attempt, Set.of(attempt.chunk()), false);
  }
}
