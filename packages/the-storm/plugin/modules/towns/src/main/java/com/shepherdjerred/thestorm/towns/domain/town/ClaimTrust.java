package com.shepherdjerred.thestorm.towns.domain.town;

import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import java.util.UUID;

/**
 * How far a claim trusts a player: members by their rank; players the claim trusts (see {@code
 * /claim trust}) for building, containers and switches on that one chunk; friends of the chunk's
 * resident, or of the town's owner elsewhere, when the claim has {@link ClaimFlag#FRIENDS} on; and
 * everyone else not at all.
 */
public final class ClaimTrust {

  /** Friendships as claims need them: asked each time a check runs, never stored on the claim. */
  @FunctionalInterface
  public interface Friends {

    /** Nobody is anyone's friend, as when the friends module is switched off. */
    Friends NONE = (a, b) -> false;

    boolean areFriends(UUID a, UUID b);
  }

  private final Friends friends;

  private ClaimTrust(Friends friends) {
    this.friends = friends;
  }

  /** Claim trust that counts friendships through {@code friends}. */
  public static ClaimTrust withFriends(Friends friends) {
    return new ClaimTrust(friends);
  }

  /**
   * How far {@code claim}, held by {@code town}, trusts {@code player} for {@code act}, with no
   * friends.
   */
  public static TrustLevel of(Town town, Claim claim, UUID player, Act act) {
    return new ClaimTrust(Friends.NONE).trust(town, claim, player, act);
  }

  /** How far {@code claim}, held by {@code town}, trusts {@code player} for {@code act}. */
  public TrustLevel trust(Town town, Claim claim, UUID player, Act act) {
    if (!town.id().equals(claim.townId())) {
      throw new IllegalArgumentException(town.name() + " does not hold " + claim.chunk());
    }
    if (claim.resident().isPresent() && !claim.resident().orElseThrow().equals(player)) {
      return trustedIf(friendOf(claim, claim.resident().orElseThrow(), player, act));
    }
    var role = town.roleOf(player);
    if (role.isPresent()) {
      return role.get().trust();
    }
    var granted =
        coveredByClaimTrust(act.action())
            && (claim.trusted().contains(player) || friendOf(claim, town.owner(), player, act));
    return trustedIf(granted);
  }

  private static TrustLevel trustedIf(boolean granted) {
    return granted ? TrustLevel.TRUSTED : TrustLevel.OUTSIDER;
  }

  /**
   * True when {@code claim} opts in, {@code act} is claim-trust level and {@code player} is {@code
   * host}'s friend.
   */
  private boolean friendOf(Claim claim, UUID host, UUID player, Act act) {
    return claim.flags().has(ClaimFlag.FRIENDS)
        && coveredByClaimTrust(act.action())
        && friends.areFriends(host, player);
  }

  /**
   * True for what claim trust grants: building and breaking, containers, and doors, switches and
   * redstone. Animals and villagers, teleports and homes stay the town's own.
   */
  public static boolean coveredByClaimTrust(Action action) {
    return switch (action) {
      case BUILD, BREAK, PLACE_ENTITY, OPEN_CONTAINER, INTERACT, USE_REDSTONE -> true;
      case DAMAGE_ENTITY, INTERACT_ENTITY, ATTACK_PLAYER, TELEPORT_INTO, SET_HOME -> false;
    };
  }
}
