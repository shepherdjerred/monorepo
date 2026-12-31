package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.mechanics.app.MechanicActions;
import java.util.List;
import java.util.Objects;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/** Counts elevator rides and the doors and switches players use, without recording who. */
final class MechanicUses {

  /** Light switches report no {@link MechanicActions} action; they count here directly. */
  private static final String LIGHT_SWITCH = "light_switch";

  /** The {@link MechanicActions} kinds counted. */
  private static final List<String> KINDS =
      List.of("lift", "bridge", "gate", "door", "hidden_switch");

  private final GameCounters counters;

  MechanicUses(GameCounters counters) {
    this.counters = counters;
    counters.declare(GameCounter.MECHANIC_USES, KINDS);
    counters.declare(GameCounter.MECHANIC_USES, List.of(LIGHT_SWITCH));
  }

  void count(MechanicActions actions, Server server) {
    actions.subscribe(action -> {
      if (KINDS.contains(action.kind())) {
        used(Objects.requireNonNull(server.getPlayer(action.player())), action.kind());
      }
    });
  }

  void lightSwitch(Player player) {
    used(player, LIGHT_SWITCH);
  }

  private void used(Player player, String kind) {
    if (GameCounters.countable(player)) {
      counters.add(GameCounter.MECHANIC_USES, kind, player.getWorld());
    }
  }
}
