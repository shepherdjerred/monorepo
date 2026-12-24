package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.players.Humans;
import java.util.List;
import java.util.Locale;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerKickEvent;

/**
 * Counts kicks of humans by Paper's kick cause, and keepalive timeouts on their own, for the
 * Prometheus endpoint. The session ledger records the same kicks per player; this only counts.
 */
public final class KickCounter implements Listener {

  static final String KICKS = "thestorm_player_kicks_total";
  static final String TIMEOUTS = "thestorm_keepalive_timeouts_total";

  private final GameMetrics.Counter kicks;
  private final GameMetrics.Counter timeouts;

  public KickCounter(GameMetrics metrics) {
    this.kicks = metrics.counter(KICKS, "Kicks of human players by kick cause.", List.of("cause"));
    this.timeouts =
        metrics.counter(TIMEOUTS, "Human players kicked for a keepalive timeout.", List.of());
    // Prometheus cannot see an increase from a series that did not exist yet.
    timeouts.add(0L);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onKick(PlayerKickEvent event) {
    if (!Humans.isHuman(event.getPlayer())) {
      return;
    }
    var cause = event.getCause();
    kicks.increment(cause.name().toLowerCase(Locale.ROOT));
    if (cause == PlayerKickEvent.Cause.TIMEOUT) {
      timeouts.increment();
    }
  }
}
