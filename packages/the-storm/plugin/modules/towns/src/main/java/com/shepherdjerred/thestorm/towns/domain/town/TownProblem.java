package com.shepherdjerred.thestorm.towns.domain.town;

/** Why a town or membership change was refused. */
public sealed interface TownProblem {

  /** The founder already belongs to a town. */
  record AlreadyInTown(String townName) implements TownProblem {}

  /** The player already has a camp. */
  record AlreadyInCamp() implements TownProblem {}

  /** Founding or chartering a town takes Governor I. */
  record NeedsGovernor() implements TownProblem {}

  /** A camp already has as many members as it may. */
  record CampFull(int limit) implements TownProblem {}

  /** The player has a town, and the command is for a camp. */
  record NotACamp() implements TownProblem {}

  /** Delete a camp with {@code /camp delete}, not {@code /town delete}. */
  record UseCampDelete() implements TownProblem {}

  /** Deleting a camp requires the word {@code delete}. */
  record ConfirmCamp() implements TownProblem {}

  /** Ranks, transfer, rename and the treasury belong to towns. */
  record TownsOnly() implements TownProblem {}

  /** The name breaks {@link TownNames}. */
  record InvalidName(String name) implements TownProblem {}

  /** The name is valid but reserved for camps. */
  record ReservedName(String name) implements TownProblem {}

  /** Another town has this name, ignoring case. */
  record NameTaken(String name) implements TownProblem {}

  /** The player is not in a town. */
  record NotInTown() implements TownProblem {}

  /** Only the owner may do this. */
  record NotOwner(TownRole role) implements TownProblem {}

  /** The confirmation did not repeat the town's name. */
  record ConfirmationMismatch(String townName) implements TownProblem {}

  /** A change to this town or player is still being saved. */
  record LeaveNation() implements TownProblem {}

  record Busy() implements TownProblem {}

  /** No town has this name. */
  record NoSuchTown(String name) implements TownProblem {}

  /** The player has no invitation (or it expired) from this town. */
  record NotInvited(String townName) implements TownProblem {}

  /** The owner cannot leave; they hand the town over or delete it. */
  record OwnerCannotLeave() implements TownProblem {}

  /** The named player is not a member of the actor's town. */
  record NotAMember(String player) implements TownProblem {}

  /** Members may not invite or kick; owners and assistants do. */
  record CannotManageMembers(TownRole role) implements TownProblem {}

  /** The named player's rank is not below the actor's. */
  record Outranked(String player) implements TownProblem {}

  /** A player cannot invite, kick, rank or hand the town to themselves. */
  record NotYourself() implements TownProblem {}

  /** The named player's rank does not allow this change: they already hold {@code role}. */
  record AlreadyRanked(String player, TownRole role) implements TownProblem {}

  /** The named player already belongs to a town. */
  record TargetInTown(String player) implements TownProblem {}

  /** There is no handover waiting to be confirmed, or it expired. */
  record NoPendingTransfer() implements TownProblem {}

  /** The named player must be online to take the town over. */
  record TargetOffline(String player) implements TownProblem {}

  /** The named player needs Governor I or better to own a town. */
  record NotAGovernor(String player) implements TownProblem {}

  /** At the named player's Governor level the town may hold only {@code limit} chunks. */
  record TooMuchLand(String player, int claims, int limit) implements TownProblem {}

  /** The named player has a camp, so they cannot take a town until it is deleted. */
  record TargetInCamp(String player) implements TownProblem {}

  /** The town already has a mayor; only a town in historical staff custody can be assigned one. */
  record NotHistorical(String townName) implements TownProblem {}

  /** Members may not hand out guest passes; owners and assistants do. */
  record CannotManageGuests(TownRole role) implements TownProblem {}

  /** The named player already holds a guest pass in the actor's town. */
  record AlreadyGuest(String player) implements TownProblem {}

  /** The named player holds no guest pass in the actor's town. */
  record NotGuest(String player) implements TownProblem {}

  /** The two towns are already allied. */
  record AlreadyAllied(String town) implements TownProblem {}

  /** The two towns have no alliance or alliance request between them. */
  record NoAlliance(String town) implements TownProblem {}

  /** An alliance request is already waiting for the other town's answer. */
  record AlliancePending(String town) implements TownProblem {}
}
