package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.mechanics.app.MechanicActions;
import java.util.List;
import java.util.Objects;
import org.bukkit.Server;

/** Counts elevator rides and the doors and switches players use, without recording who. */
final class MechanicUses {

  /** The {@link MechanicActions} kinds counted. Light switches do not report an action. */
  private static final List<String> KINDS =
      List.of("lift", "bridge", "gate", "door", "hidden_switch");

  private MechanicUses() {}

  static void count(MechanicActions actions, GameCounters counters, Server server) {
    counters.declare(GameCounter.MECHANIC_USES, KINDS);
    actions.subscribe(action -> {
      if (KINDS.contains(action.kind())) {
        var player = Objects.requireNonNull(server.getPlayer(action.player()));
        counters.add(GameCounter.MECHANIC_USES, action.kind(), player.getWorld());
      }
    });
  }
}
