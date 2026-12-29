package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.LandVerdict;
import com.shepherdjerred.thestorm.towns.domain.protection.OutsiderAccess;
import com.shepherdjerred.thestorm.towns.domain.protection.ProtectionEngine;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import java.util.Optional;
import java.util.stream.Collectors;

/** A stranger has no identity or memberships. A named preview uses live sources and gates. */
record VisitorCheck(TownsState state, Claim claim, Optional<PlayerRef> target) {
  LandVerdict verdict(Act act) {
    return target
        .map(t -> state.access(t.id(), claim, act))
        .orElseGet(() -> OutsiderAccess.visitor(claim, act));
  }

  boolean permits(Act act) {
    var result = verdict(act);
    return result.gate().isEmpty()
        && !(act.action() == Action.BUILD && result.level() == TrustLevel.GUEST);
  }

  boolean pickup() {
    if (ProtectionEngine.opensPickup(new Land.TownLand(claim), false)) return true;
    return switch (verdict(new Act(Action.OPEN_CONTAINER, Subject.ENTITY)).level()) {
      case OWNER, TRUSTED -> true;
      case GUEST, OUTSIDER -> false;
    };
  }

  String summary() {
    return TownsCopy.accessCheck(
        target.map(PlayerRef::name).orElseGet(TownsCopy::visitorPublicName),
        answer(Action.BUILD, Subject.BLOCK),
        answer(Action.BREAK, Subject.BLOCK),
        answer(Action.OPEN_CONTAINER, Subject.CONTAINER),
        answer(Action.INTERACT, Subject.DOOR));
  }

  private String answer(Action action, Subject subject) {
    var result = verdict(new Act(action, subject));
    var answer = yes(result.gate().isEmpty());
    if (result.level() == TrustLevel.GUEST) {
      if (action == Action.BUILD) answer = TownsCopy.visitorLimited();
      if (action == Action.BREAK) answer = TownsCopy.visitorOwn();
    }
    return TownsCopy.visitorAnswer(answer, reason(result));
  }

  private static String reason(LandVerdict result) {
    if (!result.sources().isEmpty())
      return result.sources().stream()
          .sorted()
          .map(VisitorCheck::source)
          .collect(Collectors.joining(", "));
    return switch (result.gate().orElseThrow()) {
      case PERSONAL -> TownsCopy.visitorPersonal();
      case OUTSIDE_BUILDERS -> TownsCopy.visitorRestricted();
      case REVOKED -> TownsCopy.visitorRevoked();
      case OWN_PLACEMENTS_ONLY -> TownsCopy.visitorOwn();
      case NO_GRANT -> TownsCopy.visitorDenied();
    };
  }

  private static String source(LandVerdict.Source source) {
    return switch (source) {
      case MEMBER -> TownsCopy.visitorSourceMember();
      case RESIDENT -> TownsCopy.visitorSourceResident();
      case FRIEND -> TownsCopy.visitorSourceFriend();
      case TRUST -> TownsCopy.visitorSourceTrust();
      case GUEST -> TownsCopy.visitorSourceGuest();
      case BUILDER -> TownsCopy.visitorSourceBuilder();
      case ALLIANCE -> TownsCopy.visitorSourceAlliance();
      case NATION -> TownsCopy.visitorSourceNation();
      case PUBLIC -> TownsCopy.visitorSourcePublic();
    };
  }

  static String yes(boolean allowed) {
    return allowed ? TownsCopy.accessYes() : TownsCopy.accessNo();
  }

  String entity(Subject subject, boolean storage) {
    var interact = yes(permits(new Act(Action.INTERACT_ENTITY, subject)));
    var move = yes(permits(new Act(Action.INTERACT_ENTITY, Subject.ENTITY)));
    var damage = yes(permits(new Act(Action.DAMAGE_ENTITY, subject)));
    return switch (subject) {
      case VILLAGER -> TownsCopy.visitorVillager(interact, move, damage);
      case VEHICLE -> {
        var extra = yes(permits(new Act(Action.OPEN_CONTAINER, Subject.CONTAINER)));
        yield TownsCopy.visitorVehicle(interact, damage)
            + (storage ? "\n" + TownsCopy.visitorStorage(extra, extra, extra) : "");
      }
      case ANIMAL -> TownsCopy.visitorAnimal(interact, move, damage);
      default -> TownsCopy.visitorDisplay(interact, damage);
    };
  }
}
