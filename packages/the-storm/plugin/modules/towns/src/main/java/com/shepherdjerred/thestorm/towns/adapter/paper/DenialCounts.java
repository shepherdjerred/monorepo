package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Act;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Land;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Reason;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Denial;
import com.shepherdjerred.thestorm.towns.domain.town.TownKind;
import java.util.UUID;

/**
 * Counts each refusal the towns module tells a player about in core's {@link ProtectionDenials}.
 */
final class DenialCounts {

  private DenialCounts() {}

  static void record(Services services, TownsState state, Denial denial) {
    var key = key(state, denial);
    ProtectionDenials.record(services, key.act(), key.reason(), key.land());
  }

  static ProtectionDenials.Key key(TownsState state, Denial denial) {
    return switch (denial) {
      case Denial.ByTown(var townId, var action) ->
          new ProtectionDenials.Key(act(action), Reason.CLAIM, townLand(state, townId));
      case Denial.ByRegion(_, var action) ->
          new ProtectionDenials.Key(act(action), Reason.REGION, Land.REGION);
      case Denial.NoPvp() ->
          new ProtectionDenials.Key(Act.ATTACK_PLAYER, Reason.PVP_OFF_HERE, Land.NONE);
      case Denial.YourPvpIsOff() ->
          new ProtectionDenials.Key(Act.ATTACK_PLAYER, Reason.ATTACKER_PVP_OFF, Land.NONE);
      case Denial.TheirPvpIsOff() ->
          new ProtectionDenials.Key(Act.ATTACK_PLAYER, Reason.VICTIM_PVP_OFF, Land.NONE);
      case Denial.NotYourPet() ->
          new ProtectionDenials.Key(Act.DAMAGE_ENTITY, Reason.OTHERS_PET, Land.NONE);
      case Denial.Locked() -> new ProtectionDenials.Key(Act.LOCK, Reason.LOCKED, Land.NONE);
      case Denial.PrivatePickup(var townId, _) ->
          new ProtectionDenials.Key(Act.PICKUP, Reason.CLAIM, townLand(state, townId));
    };
  }

  private static Land townLand(TownsState state, UUID townId) {
    return state
        .town(townId)
        .map(town -> town.kind() == TownKind.CAMP ? Land.CAMP : Land.TOWN)
        .orElse(Land.UNKNOWN);
  }

  private static Act act(Action action) {
    return switch (action) {
      case BUILD -> Act.BUILD;
      case BREAK -> Act.BREAK;
      case INTERACT -> Act.INTERACT;
      case OPEN_CONTAINER -> Act.OPEN_CONTAINER;
      case USE_REDSTONE -> Act.USE_REDSTONE;
      case DAMAGE_ENTITY -> Act.DAMAGE_ENTITY;
      case INTERACT_ENTITY -> Act.INTERACT_ENTITY;
      case PLACE_ENTITY -> Act.PLACE_ENTITY;
      case ATTACK_PLAYER -> Act.ATTACK_PLAYER;
      case TELEPORT_INTO -> Act.TELEPORT_INTO;
      case SET_HOME -> Act.SET_HOME;
    };
  }
}
