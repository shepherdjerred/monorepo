package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.google.common.collect.ImmutableList;
import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibilityChangingEvent;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.bukkit.Server;
import org.bukkit.Statistic;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Adds up how far players move, by world and way of moving, from vanilla's own movement statistics:
 * nothing runs when a player moves. Each online player is read every {@link #PERIOD}, on leaving a
 * world, on quitting and before changing staff visibility. Readings are kept in memory only. Main
 * thread only.
 */
public final class DistanceCounts implements Listener {

  public static final java.time.Duration PERIOD = java.time.Duration.ofSeconds(30);

  private static final int CENTIMETRES_PER_METRE = 100;

  /** A way of moving and the vanilla statistics, in centimetres, that make it up. */
  enum Way {
    FOOT(
        Statistic.WALK_ONE_CM,
        Statistic.SPRINT_ONE_CM,
        Statistic.CROUCH_ONE_CM,
        Statistic.WALK_ON_WATER_ONE_CM,
        Statistic.WALK_UNDER_WATER_ONE_CM),
    SWIM(Statistic.SWIM_ONE_CM),
    CLIMB(Statistic.CLIMB_ONE_CM),
    BOAT(Statistic.BOAT_ONE_CM),
    MINECART(Statistic.MINECART_ONE_CM),
    HORSE(Statistic.HORSE_ONE_CM),
    PIG(Statistic.PIG_ONE_CM),
    STRIDER(Statistic.STRIDER_ONE_CM),
    HAPPY_GHAST(Statistic.HAPPY_GHAST_ONE_CM),
    NAUTILUS(Statistic.NAUTILUS_ONE_CM),
    ELYTRA(Statistic.AVIATE_ONE_CM),
    FLY(Statistic.FLY_ONE_CM);

    private final ImmutableList<Statistic> statistics;

    Way(Statistic... statistics) {
      this.statistics = ImmutableList.copyOf(statistics);
    }

    ImmutableList<Statistic> statistics() {
      return statistics;
    }

    String subkey() {
      return name().toLowerCase(java.util.Locale.ROOT);
    }

    long centimetres(Player player) {
      var total = 0L;
      for (var statistic : statistics) {
        total += player.getStatistic(statistic);
      }
      return total;
    }
  }

  private final GameCounters counters;
  private final Server server;
  private final Map<UUID, Map<Way, Reading>> counted = new HashMap<>();

  private record Reading(long centimetres, long remainder) {}

  public DistanceCounts(GameCounters counters, Server server) {
    this.counters = counters;
    this.server = server;
    counters.declare(
        GameCounter.DISTANCE_METRES, Arrays.stream(Way.values()).map(Way::subkey).toList());
    server.getOnlinePlayers().forEach(this::start);
  }

  /** Counts what every online player moved since their last reading. */
  public void sample() {
    server.getOnlinePlayers().forEach(player -> count(player, player.getWorld()));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    start(event.getPlayer());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onWorldChange(PlayerChangedWorldEvent event) {
    count(event.getPlayer(), event.getFrom());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onVisibilityChange(PlayerVisibilityChangingEvent event) {
    var player = event.player();
    count(player, player.getWorld());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    var player = event.getPlayer();
    count(player, player.getWorld());
    counted.remove(player.getUniqueId());
  }

  private void start(Player player) {
    if (Humans.isHuman(player)) {
      var reading = new EnumMap<Way, Reading>(Way.class);
      for (var way : Way.values()) {
        reading.put(way, new Reading(way.centimetres(player), 0));
      }
      counted.put(player.getUniqueId(), reading);
    }
  }

  /** Keep only visible movement in the remainder carried into the next sample. */
  private void count(Player player, World world) {
    var last = counted.get(player.getUniqueId());
    if (last == null) {
      return;
    }
    var countable = GameCounters.countable(player);
    for (var way : Way.values()) {
      var before = Objects.requireNonNull(last.get(way));
      var now = way.centimetres(player);
      var movement = countable ? Math.max(0, now - before.centimetres()) : 0;
      var visible = before.remainder() + movement;
      var metres = visible / CENTIMETRES_PER_METRE;
      if (metres > 0) {
        counters.add(GameCounter.DISTANCE_METRES, way.subkey(), world, metres);
      }
      last.put(way, new Reading(now, visible % CENTIMETRES_PER_METRE));
    }
  }
}
