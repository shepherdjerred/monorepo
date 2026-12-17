package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/**
 * One console line when a lockable placement is given back or left unlocked, or an item move is
 * refused, and the line a player is told when a move of theirs is refused. A refused move is logged
 * again only when its reason changes, so a stuck hopper does not write every tick.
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

  static String reason(LockAccess.TransferRefusal refusal) {
    return switch (refusal) {
      case OTHER_OWNER -> "other-owner";
      case NO_PLACER -> "no-placer";
      case OTHER_PLACER -> "other-placer";
    };
  }

  /** What a player whose machine stopped is told: the two ends and why. */
  static String stopped(String from, String to, LockAccess.TransferRefusal refusal) {
    return "Items stopped moving from the "
        + from
        + " to the "
        + to
        + ": "
        + switch (refusal) {
          case OTHER_OWNER ->
              "they are locked by different players. Share both locks with your town, or have"
                  + " both owners turn on /lock hopper.";
          case NO_PLACER ->
              "one of them has no recorded owner (built before locks, generated, or put down by a"
                  + " dispenser). Break it and place it again yourself.";
          case OTHER_PLACER ->
              "one of them was placed by another player. Place your own, or turn on /lock hopper"
                  + " to let any hopper use your lock.";
        };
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
