package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.destroystokyo.paper.event.server.PaperServerListPingEvent;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.messages.domain.Cycle;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;

/**
 * Shows the next MOTD on every server-list ping, and adds the virtually present host when active.
 * Pings can arrive off the main thread, so rotation uses a compare-and-set over a random-free
 * {@link Cycle} and reads {@link HostPresence} lock-free.
 */
public final class MotdListener implements Listener {

  public record Lines(Component top, Component bottom) {
    Component withBottom(Component line) {
      return top.append(Component.newline()).append(line);
    }

    Component ordinary() {
      return withBottom(bottom);
    }
  }

  private final Lines seasonalBase;
  private final List<Component> motds;
  private final AtomicReference<Cycle> cycle;
  private final HostPresence hostPresence;
  private final Supplier<Optional<Component>> seasonalMotd;

  /**
   * The configured lines rotate; {@code hostPresence} supplies virtual host pings. Seasonal copy
   * takes precedence on the second line while an event is running.
   */
  public MotdListener(
      List<Lines> motds, HostPresence hostPresence, Supplier<Optional<Component>> seasonalMotd) {
    this.seasonalBase = motds.getFirst();
    this.motds = motds.stream().map(Lines::ordinary).toList();
    this.cycle = new AtomicReference<>(Cycle.of(this.motds.size()));
    this.hostPresence = hostPresence;
    this.seasonalMotd = seasonalMotd;
  }

  @EventHandler
  public void onPing(PaperServerListPingEvent event) {
    event.motd(
        seasonalMotd
            .get()
            .map(seasonalBase::withBottom)
            .orElseGet(() -> motds.get(cycle.getAndUpdate(Cycle::next).position())));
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
