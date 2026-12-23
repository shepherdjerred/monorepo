package com.shepherdjerred.thestorm.towns.domain.town;

import java.util.UUID;

/**
 * Two towns allied: while {@link Status#ACTIVE}, each town's members hold guest building rights on
 * the other's shared claims, exactly like a {@link GuestPass} that covers a whole town. Either
 * owner can end it. The pair is stored sorted by id so one alliance has one identity.
 *
 * @param firstTown the lower town id of the pair
 * @param secondTown the higher town id of the pair
 * @param requestedByTown the town that asked
 * @param status whether the other town has accepted yet
 */
public record TownAlliance(
    UUID firstTown, UUID secondTown, UUID requestedByTown, TownAlliance.Status status) {

  /** Whether the other town has agreed. */
  public enum Status {
    PENDING,
    ACTIVE
  }

  public TownAlliance {
    if (firstTown.compareTo(secondTown) >= 0) {
      throw new IllegalArgumentException("alliance towns must be stored sorted: " + firstTown);
    }
    if (!requestedByTown.equals(firstTown) && !requestedByTown.equals(secondTown)) {
      throw new IllegalArgumentException("alliance requester is outside the pair");
    }
  }

  /** An alliance between {@code a} and {@code b}, requested by {@code requestedByTown}. */
  public static TownAlliance between(UUID a, UUID b, UUID requestedByTown, Status status) {
    return a.compareTo(b) < 0
        ? new TownAlliance(a, b, requestedByTown, status)
        : new TownAlliance(b, a, requestedByTown, status);
  }

  /** The pair key, {@code "first:second"}. */
  public String key() {
    return firstTown + ":" + secondTown;
  }

  /** Whether {@code townId} is one of the two. */
  public boolean involves(UUID townId) {
    return firstTown.equals(townId) || secondTown.equals(townId);
  }

  /** The other town of the pair. */
  public UUID other(UUID townId) {
    if (firstTown.equals(townId)) {
      return secondTown;
    }
    if (secondTown.equals(townId)) {
      return firstTown;
    }
    throw new IllegalArgumentException(townId + " is not in this alliance");
  }

  /** This alliance, accepted. */
  public TownAlliance accepted() {
    return new TownAlliance(firstTown, secondTown, requestedByTown, Status.ACTIVE);
  }
}
