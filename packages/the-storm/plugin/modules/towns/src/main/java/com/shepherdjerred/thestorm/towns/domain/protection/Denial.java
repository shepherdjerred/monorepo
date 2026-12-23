package com.shepherdjerred.thestorm.towns.domain.protection;

import java.util.Optional;
import java.util.UUID;

/** Why an act was refused, for the message the player sees. */
public sealed interface Denial {

  /** The land belongs to a town that does not let this player do that. */
  record ByTown(UUID townId, Action action) implements Denial {}

  /** A guest builder tried something beyond placing and taking back their own blocks. */
  record AsGuest(UUID townId, Action action) implements Denial {}

  /** The land is an admin region that does not allow that. */
  record ByRegion(String regionName, Action action) implements Denial {}

  /** PvP is off where the attacker or the victim stands. */
  record NoPvp() implements Denial {}

  /** The attacker has PvP off. */
  record YourPvpIsOff() implements Denial {}

  /** The player they attack has PvP off. */
  record TheirPvpIsOff() implements Denial {}

  /** The creature is someone else's tamed pet. */
  record NotYourPet() implements Denial {}

  /** The container is locked and the player may not open or break it. */
  record Locked() implements Denial {}

  /**
   * The claim keeps items dropped on it for its own players (see {@code PRIVATE_PICKUP}).
   *
   * @param townId the town holding the claim
   * @param resident the member whose personal chunk it is; empty on the town's shared land
   */
  record PrivatePickup(UUID townId, Optional<UUID> resident) implements Denial {}
}
