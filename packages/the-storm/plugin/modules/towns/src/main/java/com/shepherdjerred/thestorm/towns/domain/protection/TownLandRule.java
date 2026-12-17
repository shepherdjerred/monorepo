package com.shepherdjerred.thestorm.towns.domain.protection;

import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;

/**
 * A town's claim: its owner and trusted members may do anything; outsiders only what the claim's
 * public flags open (see {@link OutsiderAccess}). PvP follows the claim's PVP flag for everyone,
 * members included.
 */
final class TownLandRule {

  private final TrustLookup trust;

  TownLandRule(TrustLookup trust) {
    this.trust = trust;
  }

  Verdict decide(Actor actor, Act act, Claim claim) {
    if (act.action() == Action.ATTACK_PLAYER) {
      return claim.flags().has(ClaimFlag.PVP)
          ? Verdict.allow()
          : new Verdict.Deny(new Denial.NoPvp());
    }
    return switch (trust.trustOf(actor.player(), claim, act)) {
      case OWNER, TRUSTED -> Verdict.allow();
      case OUTSIDER -> outsider(act, claim);
    };
  }

  /**
   * Picking up an item dropped on {@code claim}: anyone may, unless the claim has {@link
   * ClaimFlag#PRIVATE_PICKUP} on. Then its members, the players it trusts and (with {@link
   * ClaimFlag#FRIENDS} on) friends may, as for its containers.
   */
  Verdict decidePickup(Actor actor, Claim claim) {
    if (!claim.flags().has(ClaimFlag.PRIVATE_PICKUP)) {
      return Verdict.allow();
    }
    return switch (trust.trustOf(actor.player(), claim, ProtectionEngine.PICK_UP)) {
      case OWNER, TRUSTED -> Verdict.allow();
      case OUTSIDER -> new Verdict.Deny(new Denial.PrivatePickup(claim.townId(), claim.resident()));
    };
  }

  private static Verdict outsider(Act act, Claim claim) {
    return OutsiderAccess.opens(act.action(), claim.flags())
        ? Verdict.allow()
        : new Verdict.Deny(new Denial.ByTown(claim.townId(), act.action()));
  }
}
