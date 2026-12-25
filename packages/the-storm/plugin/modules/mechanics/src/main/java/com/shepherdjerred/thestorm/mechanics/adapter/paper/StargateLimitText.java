package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.mechanics.app.Gatekeeper;
import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateLimits;

/** Tells players how many Stargates they own, may own, and what raises the limit. */
record StargateLimitText(StargateLimits limits) {

  /** Why a player at their limit cannot build another gate. */
  String refusal(int level, int owned) {
    var limit = limits.at(level);
    return limits
        .next(level)
        .map(raise ->
            MechanicsCopy.stargateCreationLimitNextLevel(
                owned, limit, Gatekeeper.levelName(raise.level()), raise.limit()))
        .orElseGet(() -> MechanicsCopy.stargateCreationLimitReached(owned, limit));
  }

  /** The player's current count and limit, for {@code /stargate}. */
  String status(int level, int owned) {
    var limit = limits.at(level);
    return limits
        .next(level)
        .map(raise ->
            MechanicsCopy.stargateCommandStatusNextLevel(
                owned, limit, Gatekeeper.levelName(raise.level()), raise.limit()))
        .orElseGet(() -> MechanicsCopy.stargateCommandStatus(owned, limit));
  }

  String needsLevel() {
    return MechanicsCopy.stargateNeedMechanicAndAccess(Gatekeeper.levelName(limits.buildLevel()));
  }
}
