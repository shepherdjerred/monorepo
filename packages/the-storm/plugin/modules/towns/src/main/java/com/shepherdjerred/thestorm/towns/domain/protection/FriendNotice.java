package com.shepherdjerred.thestorm.towns.domain.protection;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.UUID;

/** What an outsider and the online owner hear when a friend-shaped action is refused. */
public final class FriendNotice {

  private FriendNotice() {}

  /** Build, doors and switches, containers, and teleporting in. */
  public static boolean alerts(Action action) {
    return switch (action) {
      case BUILD, INTERACT, USE_REDSTONE, OPEN_CONTAINER, TELEPORT_INTO -> true;
      case BREAK, INTERACT_ENTITY, DAMAGE_ENTITY, PLACE_ENTITY, ATTACK_PLAYER, SET_HOME -> false;
    };
  }

  /**
   * True when {@code actor} is not a member and {@code action} is one they may need an invite for.
   */
  public static boolean shouldAlert(Town town, UUID actor, Action action) {
    return alerts(action) && town.roleOf(actor).isEmpty();
  }

  /** Told to the visitor. {@code ownerAccount} is the name {@code /camp join} accepts. */
  public static String visitor(Town town, Action action, String ownerAccount) {
    var verb = verb(action);
    if (town.isCamp()) {
      return TownsCopy.denialFriendVisitorCamp(verb, town.name(), ownerAccount);
    }
    return TownsCopy.denialFriendVisitorTown(verb, town.name());
  }

  /** Told to the owner. {@code visitor} is the name {@code /camp invite} accepts. */
  public static String owner(Town town, Action action, String visitor) {
    var verb = verb(action);
    if (town.isCamp()) {
      return TownsCopy.denialFriendOwnerCamp(visitor, verb);
    }
    return TownsCopy.denialFriendOwnerTown(visitor, verb);
  }

  private static String verb(Action action) {
    return switch (action) {
      case BUILD -> TownsCopy.denialVerbBuild();
      case INTERACT, INTERACT_ENTITY -> TownsCopy.denialVerbInteract();
      case USE_REDSTONE -> TownsCopy.denialVerbUseRedstone();
      case OPEN_CONTAINER -> TownsCopy.denialVerbOpenContainer();
      case TELEPORT_INTO -> TownsCopy.denialFriendVerbTeleport();
      case BREAK -> TownsCopy.denialVerbBreak();
      case DAMAGE_ENTITY -> TownsCopy.denialVerbDamageEntity();
      case PLACE_ENTITY -> TownsCopy.denialVerbPlaceEntity();
      case ATTACK_PLAYER -> TownsCopy.denialVerbAttackPlayer();
      case SET_HOME -> TownsCopy.denialVerbSetHome();
    };
  }
}
