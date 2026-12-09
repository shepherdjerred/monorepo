package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/**
 * One console line when a lockable placement is given back, or an item move is refused. A refused
 * move is logged again only when its reason changes, so a stuck hopper does not write every tick.
 */
final class LockTrace {

  private final Map<String, String> moves = new HashMap<>();

  static String returned(String placed, String reason) {
    return "lock-return " + placed + " reason=" + reason;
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
