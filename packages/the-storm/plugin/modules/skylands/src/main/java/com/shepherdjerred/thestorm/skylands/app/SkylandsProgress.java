package com.shepherdjerred.thestorm.skylands.app;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * What players achieve in Skylands, for modules that reward it. Says nothing before the world
 * opens, so what testers do is neither announced nor counted. Safe from any thread.
 */
public final class SkylandsProgress {

  /** Told on whichever thread the news arrives. */
  public interface Listener {
    /** Skylands is open to everyone who has earned it. Players may already be inside. */
    void opened();

    /**
     * {@code player} is credited with a boss that Skylands asks for, perhaps one they already had.
     */
    void defeated(UUID player);

    /**
     * {@code player} came to the place {@code id}, perhaps not for the first time.
     *
     * @param id as in {@link SkylandsPlaces.Place#id}
     */
    void reached(UUID player, String id);
  }

  private final List<Listener> listeners = new CopyOnWriteArrayList<>();
  private final Map<UUID, String> last = new ConcurrentHashMap<>();
  private final BossKills kills;
  private volatile boolean open;

  public SkylandsProgress(BossKills kills) {
    this.kills = kills;
  }

  public void subscribe(Listener listener) {
    listeners.add(listener);
  }

  public boolean isOpen() {
    return open;
  }

  /** Whether {@code player} has helped defeat every boss that Skylands asks for. */
  public boolean hasEarnedEntry(UUID player) {
    return kills.missing(player).filter(Set::isEmpty).isPresent();
  }

  /** Notes what the operator has set. */
  public void update(boolean nowOpen) {
    var before = open;
    open = nowOpen;
    if (nowOpen && !before) listeners.forEach(Listener::opened);
  }

  /** Notes that {@code player} helped defeat a boss. */
  public void defeated(UUID player) {
    if (open) listeners.forEach(listener -> listener.defeated(player));
  }

  /** Notes that {@code player} is at the place {@code id}. Repeats while they stay are ignored. */
  public void at(UUID player, String id) {
    if (!open || id.equals(last.put(player, id))) return;
    listeners.forEach(listener -> listener.reached(player, id));
  }

  /** Forgets where {@code player} was. */
  public void left(UUID player) {
    last.remove(player);
  }
}
