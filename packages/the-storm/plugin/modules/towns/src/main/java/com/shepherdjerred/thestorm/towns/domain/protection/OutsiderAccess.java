package com.shepherdjerred.thestorm.towns.domain.protection;

import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;

/**
 * What opens each action to outsiders on a town's claim. Lockable block containers are decided by
 * their lock first (see the lock domain): an unlocked one someone placed is anyone's to open,
 * wherever it stands; everything else that holds items (carts, chest boats, composters, a chest
 * nobody placed) follows this table.
 */
public final class OutsiderAccess {

  private OutsiderAccess() {}

  /** How outsiders get to do an action on a claim. */
  public sealed interface Opening {

    /** Open while the claim has {@code flag} on. */
    record ByFlag(ClaimFlag flag) implements Opening {}

    /** No public flag grants this action. */
    record Never() implements Opening {}
  }

  /**
   * What opens {@code action} to outsiders. Opening a container follows building: whoever may break
   * a container may as well open it.
   */
  public static Opening opening(Action action) {
    return switch (action) {
      case BUILD, BREAK, PLACE_ENTITY, OPEN_CONTAINER -> new Opening.ByFlag(ClaimFlag.PUBLIC_BUILD);
      case INTERACT, USE_REDSTONE -> new Opening.ByFlag(ClaimFlag.PUBLIC_SWITCHES);
      case INTERACT_ENTITY -> new Opening.ByFlag(ClaimFlag.PUBLIC_ENTITIES);
      case DAMAGE_ENTITY -> new Opening.Never();
      case ATTACK_PLAYER -> new Opening.ByFlag(ClaimFlag.PVP);
      case TELEPORT_INTO -> new Opening.ByFlag(ClaimFlag.PUBLIC_ARRIVALS);
      case SET_HOME -> new Opening.Never();
    };
  }

  /** An unnamed player without any trusted groups, friendships or invitations. */
  public static LandVerdict visitor(
      com.shepherdjerred.thestorm.towns.domain.land.Claim claim, Act act) {
    if (claim.resident().isPresent()) return LandVerdict.deny(LandVerdict.Gate.PERSONAL);
    return opens(act, claim.flags())
        ? LandVerdict.allow(TrustLevel.OUTSIDER, java.util.Set.of(LandVerdict.Source.PUBLIC))
        : LandVerdict.deny(LandVerdict.Gate.NO_GRANT);
  }

  /** A public market permits trading and riding, never moving animals or handling displays. */
  public static boolean opens(Act act, ClaimFlags flags) {
    if (act.action() == Action.INTERACT_ENTITY
        && act.subject() != Subject.VILLAGER
        && act.subject() != Subject.VEHICLE) return false;
    return opens(act.action(), flags);
  }

  /** True when a claim with {@code flags} lets outsiders do {@code action}. */
  public static boolean opens(Action action, ClaimFlags flags) {
    return switch (opening(action)) {
      case Opening.ByFlag(var flag) -> flags.has(flag);
      case Opening.Never _ -> false;
    };
  }
}
