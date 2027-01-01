package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.util.UUID;

/** Why a claim, unclaim or flag change was refused. */
public sealed interface ClaimProblem {

  /** The player is not in a town. */
  record NotInTown() implements ClaimProblem {}

  /** The player's role may not manage claims. */
  record CannotManageClaims(TownRole role) implements ClaimProblem {}

  /** Claims are not allowed in this world. */
  record WorldNotClaimable(String world) implements ClaimProblem {}

  /** An admin region overlaps the chunk. */
  record InsideRegion(String regionName) implements ClaimProblem {}

  /** A town already holds the chunk. */
  record AlreadyClaimed(UUID townId) implements ClaimProblem {}

  /** The chunk shares no edge with the town's existing claims. */
  record NotAdjacent() implements ClaimProblem {}

  /** Removing this chunk would split the town's remaining land. */
  record WouldDisconnect() implements ClaimProblem {}

  /** Another town's claim is within the buffer. */
  record TooCloseToTown(UUID townId, int buffer) implements ClaimProblem {}

  /** The town holds as many chunks as it may; {@code nextLimit} is 0 when already at max. */
  record LimitReached(int limit, int nextLimit) implements ClaimProblem {}

  /**
   * The camp holds as many chunks as a camp may; chartering raises the cap to {@code townLimit}.
   */
  record CampLimitReached(int limit, boolean ownerHasGovernor, int townLimit)
      implements ClaimProblem {}

  /** Nobody holds the chunk. */
  record NotClaimed() implements ClaimProblem {}

  /** Another town holds the chunk. */
  record OwnedByOtherTown(UUID townId) implements ClaimProblem {}

  /** A change to this town or chunk is still being saved. */
  record Busy() implements ClaimProblem {}

  record InvalidRadius(int maximum) implements ClaimProblem {}

  record ChangedPreview() implements ClaimProblem {}

  /** Staff land work needs an existing camp or a town with an assigned mayor. */
  record NoOwnedHolding(String name) implements ClaimProblem {}

  record OutpostOnly() implements ClaimProblem {}

  record NoSlot() implements ClaimProblem {}

  record PublicRoute() implements ClaimProblem {}

  /** Claim trust is for outsiders; the named player is already a member of the town. */
  record TrustsMember(String player) implements ClaimProblem {}

  /** The named player is already trusted on this claim. */
  record AlreadyTrusted(String player) implements ClaimProblem {}

  /** The named player is not trusted on this claim. */
  record NotTrusted(String player) implements ClaimProblem {}

  /** This chunk is already that member's. */
  record FixedCenter() implements ClaimProblem {}

  record OutsideBuildersOff() implements ClaimProblem {}

  record UnavailableHome() implements ClaimProblem {}

  record AlreadyPersonal() implements ClaimProblem {}

  /** This chunk already belongs to the whole group. */
  record AlreadyShared() implements ClaimProblem {}

  /** Only the resident or the owner may return a personal chunk to the group. */
  record NotYourChunk() implements ClaimProblem {}
}
