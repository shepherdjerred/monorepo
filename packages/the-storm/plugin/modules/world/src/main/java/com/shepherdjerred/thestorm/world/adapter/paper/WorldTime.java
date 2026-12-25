package com.shepherdjerred.thestorm.world.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.world.app.WildWorld;
import com.shepherdjerred.thestorm.world.app.WildWorlds;
import com.shepherdjerred.thestorm.world.domain.RecentWorlds;
import java.time.Duration;
import java.util.HashMap;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

/**
 * Samples which survival overworld each player is in and keeps their {@link RecentWorlds} in player
 * data. Arena fights are left out: the arena stands in an overworld the fighter may not live in.
 * Main thread only.
 */
public final class WorldTime {

  /** How often {@link #sample} runs, and the time each sample counts for. */
  public static final Duration PERIOD = Duration.ofMinutes(1);

  private static final String PREFIX = "recent_world_";

  private final Server server;
  private final WildWorlds worlds;
  private final Services services;

  public WorldTime(Server server, WildWorlds worlds, Services services) {
    this.server = server;
    this.worlds = worlds;
    this.services = services;
  }

  /** Adds one {@link #PERIOD} for every player in a survival overworld. */
  public void sample() {
    for (var player : server.getOnlinePlayers()) {
      var world = player.getWorld().getName();
      if (!Humans.isHuman(player) || worlds.named(world).isEmpty() || fighting(player)) {
        continue;
      }
      write(player, read(player).spent(world, PERIOD));
    }
  }

  /** The overworld {@code player} spent the most time in recently, or the default for a new one. */
  String mostRecent(Player player) {
    return read(player).most().orElseGet(() -> worlds.defaultWorld().name());
  }

  private boolean fighting(Player player) {
    return services
        .find(ArenaSessions.class)
        .map(arenas -> arenas.contains(player.getUniqueId()))
        .orElse(false);
  }

  private RecentWorlds read(Player player) {
    var data = player.getPersistentDataContainer();
    var seconds = new HashMap<String, Double>();
    for (var world : worlds.worlds()) {
      var spent = data.get(key(world), PersistentDataType.DOUBLE);
      if (spent != null) seconds.put(world.name(), spent);
    }
    return new RecentWorlds(seconds);
  }

  private void write(Player player, RecentWorlds recent) {
    var data = player.getPersistentDataContainer();
    for (var world : worlds.worlds()) {
      var spent = recent.seconds().get(world.name());
      if (spent != null) data.set(key(world), PersistentDataType.DOUBLE, spent);
    }
  }

  private static NamespacedKey key(WildWorld world) {
    return new NamespacedKey("thestorm", PREFIX + world.name());
  }
}
