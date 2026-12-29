package com.shepherdjerred.thestorm.friends.adapter.paper;

import com.shepherdjerred.thestorm.core.players.FriendAccess.Area;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Basis;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Capability;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Effect;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Impact;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.friends.app.FriendService.Review;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendsCopy;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.TreeMap;
import net.kyori.adventure.text.Component;

/** Only the viewer's own property appears in either a summary or the itemized review. */
final class AccessText {
  private AccessText() {}

  static String title(FriendChange change, String player) {
    return switch (change) {
      case FriendChange.Requested _ -> FriendsCopy.reviewAsk(player);
      case FriendChange.Befriended _ -> FriendsCopy.reviewAccept(player);
      case FriendChange.Unfriended _ -> FriendsCopy.reviewRemove(player);
      case FriendChange.Withdrawn _ -> FriendsCopy.reviewWithdraw(player);
      case FriendChange.Declined _ -> throw new IllegalArgumentException("decline is not a review");
    };
  }

  static String approval(FriendChange change) {
    return switch (change) {
      case FriendChange.Requested _ -> FriendsCopy.reviewSend();
      case FriendChange.Befriended _ -> FriendsCopy.reviewAgree();
      case FriendChange.Unfriended _ -> FriendsCopy.reviewStop();
      case FriendChange.Withdrawn _ -> FriendsCopy.reviewRevoke();
      case FriendChange.Declined _ -> throw new IllegalArgumentException("decline is not a review");
    };
  }

  static Screen.Content summary(Review review, String player, Optional<Area> area) {
    if (review.plan().change() instanceof FriendChange.Withdrawn)
      return new Screen.Content(
          Component.text(FriendsCopy.reviewWithdrawBody()), Optional.empty(), Optional.empty());
    var remove = review.plan().change() instanceof FriendChange.Unfriended;
    var lines = new ArrayList<String>();
    var effects =
        review.plan().impact().effects().stream()
            .filter(effect -> area.isEmpty() || effect.scope().area() == area.orElseThrow())
            .toList();
    var gains = effects.stream().filter(effect -> effect.basis() == Basis.FRIEND).toList();
    if (gains.isEmpty()) {
      lines.add(
          area.map(value -> FriendsCopy.reviewNoChange(area(value)))
              .orElseGet(FriendsCopy::reviewNone));
    } else {
      lines.add(remove ? FriendsCopy.reviewLoses(player) : FriendsCopy.reviewGains(player));
      grouped(gains, lines);
    }
    if (!remove && (area.isEmpty() || area.get() == Area.LOCK))
      lines.add(FriendsCopy.reviewFuture());
    if (review.plan().autoTeleport())
      lines.add(remove ? FriendsCopy.reviewAutoEnds() : FriendsCopy.reviewAuto());
    return new Screen.Content(
        Component.text(String.join("\n", lines)),
        Optional.of(
            new Screen.Section(
                Component.text(FriendsCopy.reviewLimits()),
                Component.text(protection(effects, remove)))),
        area.map(Area::name));
  }

  private static String protection(List<Effect> effects, boolean remove) {
    var lines = new ArrayList<String>();
    var protectedCount = count(effects.stream().filter(e -> e.basis() == Basis.PROTECTED).toList());
    var outside = count(effects.stream().filter(e -> e.basis() == Basis.OUTSIDE_BUILDERS).toList());
    if (outside > 0) lines.add(FriendsCopy.reviewOutside(outside));
    var remaining =
        count(
            effects.stream()
                .filter(e ->
                    e.basis() != Basis.FRIEND
                        && e.basis() != Basis.PROTECTED
                        && e.basis() != Basis.OUTSIDE_BUILDERS)
                .toList());
    if (protectedCount > 0) lines.add(FriendsCopy.reviewProtected(protectedCount));
    if (remaining > 0) lines.add(FriendsCopy.reviewRemaining(remaining));
    lines.add(remove ? FriendsCopy.reviewEnds() : FriendsCopy.reviewBounds());
    return String.join("\n", lines);
  }

  private static void grouped(List<Effect> gains, List<String> lines) {
    var byPlace = new TreeMap<String, java.util.EnumSet<Capability>>();
    var labels = new TreeMap<String, String>();
    for (var effect : gains) {
      var key = where(effect);
      var label =
          effect.scope().label().isEmpty()
              ? area(effect.scope().area())
              : area(effect.scope().area()) + " · " + effect.scope().label();
      labels.put(key, label);
      byPlace
          .computeIfAbsent(key, ignored -> java.util.EnumSet.noneOf(Capability.class))
          .add(effect.capability());
    }
    var groups = new TreeMap<String, Integer>();
    byPlace.forEach((key, rights) -> {
      var actions =
          rights.equals(
                  java.util.EnumSet.of(
                      Capability.BUILD,
                      Capability.BREAK,
                      Capability.USE_STORAGE,
                      Capability.USE_CONTROLS))
              ? FriendsCopy.reviewFullBuild()
              : String.join(", ", rights.stream().map(AccessText::right).toList());
      groups.merge(labels.get(key) + " · " + actions, 1, Integer::sum);
    });
    groups.forEach((description, count) -> lines.add(count + " × " + description));
  }

  static String category(Impact impact, Area area) {
    return FriendsCopy.reviewScope(
        area(area),
        count(
            impact.effects().stream()
                .filter(e -> e.scope().area() == area && e.basis() == Basis.FRIEND)
                .toList()));
  }

  private static long count(List<Effect> effects) {
    return effects.stream()
        .map(effect -> effect.scope().area() + " " + where(effect))
        .distinct()
        .count();
  }

  private static String where(Effect effect) {
    return effect.scope().area() == Area.LOCK
        ? FriendsCopy.reviewBlock(
            effect.position().world(),
            effect.position().x(),
            effect.position().y(),
            effect.position().z())
        : FriendsCopy.reviewChunk(
            effect.scope().label(),
            effect.position().world(),
            effect.position().x(),
            effect.position().z());
  }

  static String detail(Effect effect) {
    var basis =
        switch (effect.basis()) {
          case FRIEND -> FriendsCopy.reviewFriend();
          case MEMBER -> FriendsCopy.reviewMember();
          case NATION -> FriendsCopy.reviewNation();
          case OUTSIDE_BUILDERS -> FriendsCopy.reviewOutsideReason();
          case INVITATION -> FriendsCopy.reviewInvitation();
          case GROUP -> FriendsCopy.reviewGroup();
          case PUBLIC -> FriendsCopy.reviewPublic();
          case PROTECTED -> FriendsCopy.reviewBlocked();
        };
    return FriendsCopy.reviewDetail(where(effect), right(effect.capability()), basis);
  }

  private static String right(Capability capability) {
    return switch (capability) {
      case BUILD -> FriendsCopy.reviewBuild();
      case BREAK -> FriendsCopy.reviewBreak();
      case USE_STORAGE -> FriendsCopy.reviewStorage();
      case USE_CONTROLS -> FriendsCopy.reviewControls();
      case PLACE_AND_RECOVER -> FriendsCopy.reviewGuest();
      case OPEN_LOCK -> FriendsCopy.reviewOpen();
    };
  }

  private static String area(Area area) {
    return switch (area) {
      case HOME -> FriendsCopy.reviewHome();
      case CAMP -> FriendsCopy.reviewCamp();
      case TOWN -> FriendsCopy.reviewTown();
      case LOCK -> FriendsCopy.reviewLock();
    };
  }
}
