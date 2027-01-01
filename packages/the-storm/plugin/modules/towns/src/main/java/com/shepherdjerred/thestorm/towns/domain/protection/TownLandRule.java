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

  Verdict decide(Actor actor, Act act, Claim claim, boolean placement) {
    if (act.action() == Action.ATTACK_PLAYER) {
      return claim.flags().has(ClaimFlag.PVP)
          ? Verdict.allow()
          : new Verdict.Deny(new Denial.NoPvp());
    }
    if (trust.suspended(actor.player(), claim))
      return new Verdict.Deny(new Denial.ByTown(claim.townId(), act.action()));
    return switch (trust.trustOf(actor.player(), claim, act)) {
      case OWNER, TRUSTED -> Verdict.allow();
      case GUEST -> guest(act, claim, placement);
      case OUTSIDER -> outsider(act, claim);
    };
  }

  /**
   * A guest builder may place and use doors and switches. Breaking is only allowed for blocks the
   * guest placed themselves, which the Paper layer checks separately (it knows the blocks); here it
   * is denied, and the adapter lets the guest's own placements through.
   */
  private static Verdict guest(Act act, Claim claim, boolean placement) {
    return switch (act.action()) {
      case TELEPORT_INTO -> outsider(act, claim);
      case BUILD ->
          placement
              ? Verdict.allow()
              : new Verdict.Deny(new Denial.AsGuest(claim.townId(), act.action()));
      case INTERACT, USE_REDSTONE -> Verdict.allow();
      case BREAK,
          OPEN_CONTAINER,
          PLACE_ENTITY,
          DAMAGE_ENTITY,
          INTERACT_ENTITY,
          ATTACK_PLAYER,
          SET_HOME ->
          new Verdict.Deny(new Denial.AsGuest(claim.townId(), act.action()));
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
      case GUEST, OUTSIDER ->
          new Verdict.Deny(new Denial.PrivatePickup(claim.townId(), claim.resident()));
    };
  }

  private static Verdict outsider(Act act, Claim claim) {
    return OutsiderAccess.visitor(claim, act).gate().isEmpty()
        ? Verdict.allow()
        : new Verdict.Deny(new Denial.ByTown(claim.townId(), act.action()));
  }
}
