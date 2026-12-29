package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/**
 * One console line when a lockable placement is given back or left unlocked, an item move is
 * refused, or redstone is blocked on a locked machine, and the line a player is told when a move of
 * theirs is refused. A refused move or redstone activation is logged again only when its reason
 * changes, so a stuck machine does not write every tick.
 */
final class LockTrace {

  private final Map<String, String> moves = new HashMap<>();

  static String returned(String placed, String reason) {
    return "lock-return " + placed + " reason=" + reason;
  }

  /** A door, trapdoor or gate that could not be locked and was left in place, unlocked. */
  static String kept(String placed, String reason) {
    return "lock-skip " + placed + " reason=" + reason;
  }

  static String move(String from, String to, String reason) {
    return "lock-move " + from + " -> " + to + " reason=" + reason;
  }

  static String redstone(String spot, String material, String reason) {
    return "lock-redstone " + spot + " " + material + " reason=" + reason;
  }

  static String reason(LockAccess.TransferRefusal refusal) {
    return switch (refusal) {
      case OTHER_OWNER -> "other-owner";
      case NO_PLACER -> "no-placer";
      case OTHER_PLACER -> "other-placer";
    };
  }

  static String reason(LockAccess.RedstoneRefusal refusal) {
    return switch (refusal) {
      case WILDERNESS -> "wilderness";
      case PUBLIC_SWITCHES -> "public-switches";
      case PUBLIC_BUILD -> "public-build";
      case CLAIM_ACCESS_WIDER -> "claim-access-wider";
      case FOREIGN_POWER -> "foreign-power";
    };
  }

  /** What a player whose machine stopped is told: the two ends and why. */
  static String stopped(String from, String to, LockAccess.TransferRefusal refusal) {
    return TownsCopy.lockTransferStopped(
        from,
        to,
        switch (refusal) {
          case OTHER_OWNER -> TownsCopy.lockTransferReasonOtherOwner();
          case NO_PLACER -> TownsCopy.lockTransferReasonNoPlacer();
          case OTHER_PLACER -> TownsCopy.lockTransferReasonOtherPlacer();
        });
  }

  /** The line to log, or empty when {@code site} was already refused for {@code reason}. */
  Optional<String> moveOnce(String site, String line, String reason) {
    var previous = moves.put(site, reason);
    if (reason.equals(previous)) {
      return Optional.empty();
    }
    return Optional.of(line);
  }

  /** Forgets {@code site}, so the next refusal is logged. */
  void allowed(String site) {
    moves.remove(site);
  }
}
