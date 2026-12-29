package com.shepherdjerred.thestorm.towns.domain.claiming;

import java.util.Optional;

/** Leaders may always claim. Residents follow the town's expansion setting. */
final class ClaimPermissionRule implements ClaimRule {

  @Override
  public Optional<ClaimProblem> check(ClaimAttempt attempt) {
    var role = attempt.role();
    if (role.managesClaims()
        || attempt.town().isCamp()
        || attempt.map().charter(attempt.town().id()).membersClaim()) {
      return Optional.empty();
    }
    return Optional.of(new ClaimProblem.CannotManageClaims(role));
  }
}
