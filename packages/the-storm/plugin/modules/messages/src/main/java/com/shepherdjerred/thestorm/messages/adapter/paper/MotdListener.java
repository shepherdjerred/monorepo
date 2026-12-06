package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.destroystokyo.paper.event.server.PaperServerListPingEvent;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.messages.domain.Cycle;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.text.Component;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;

/**
 * Shows the next MOTD on every server-list ping, and adds the virtually present host when active.
 * Pings can arrive off the main thread, so rotation uses a compare-and-set over a random-free
 * {@link Cycle} and reads {@link HostPresence} lock-free.
 */
public final class MotdListener implements Listener {

  private final List<Component> motds;
  private final AtomicReference<Cycle> cycle;
  private final HostPresence hostPresence;

  /** {@code motds} are the complete two-line messages. */
  public MotdListener(List<Component> motds) {
    this(motds, new HostPresence());
  }

  /**
   * {@code motds} are the complete two-line messages; {@code hostPresence} supplies virtual host
   * pings.
   */
  public MotdListener(List<Component> motds, HostPresence hostPresence) {
    this.motds = List.copyOf(motds);
    this.cycle = new AtomicReference<>(Cycle.of(this.motds.size()));
    this.hostPresence = hostPresence;
  }

  @EventHandler
  public void onPing(PaperServerListPingEvent event) {
    var shown = cycle.getAndUpdate(Cycle::next);
    event.motd(motds.get(shown.position()));
    if (event.shouldHidePlayers()) {
      return;
    }
    hostPresence
        .active()
        .filter(HostPresence.Identity::includeInServerListPing)
        .ifPresent(host -> {
          var listed = event.getListedPlayers();
          if (listed.stream().noneMatch(player -> player.id().equals(host.uuid()))) {
            event.setNumPlayers(event.getNumPlayers() + 1);
            listed.add(new PaperServerListPingEvent.ListedPlayerInfo(host.name(), host.uuid()));
          }
        });
  }
}
