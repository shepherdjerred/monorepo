package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.stats.domain.WorldClassifier;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.slf4j.Logger;

/** Samples observed survival mining; placement knowledge is limited to this server process. */
public final class MiningSignals implements Listener {
  private static final long MAX_GAP_MS = 30_000;
  private static final int MAX_PLACEMENTS = 100_000;

  private record Position(UUID world, int x, int y, int z) {
    static Position of(Block block) {
      return new Position(block.getWorld().getUID(), block.getX(), block.getY(), block.getZ());
    }
  }

  private record Key(UUID player, String world) {}

  private static final class Sample {
    private final String name;
    private final Instant started;
    private Instant ended;
    private int diamond;
    private int other;
    private int placed;
    private long activeMs;

    Sample(String name, Instant at) {
      this.name = name;
      this.started = at;
      this.ended = at;
    }
  }

  private final StormDatabase database;
  private final PlayerStateReader state;
  private final InstantSource clock;
  private final Supplier<UUID> ids;
  private final Logger logger;
  private final Map<Key, Sample> pending = new HashMap<>();
  private final Map<Key, Instant> lastBreak = new HashMap<>();
  private final LinkedHashSet<Position> placements = new LinkedHashSet<>();

  public record Dependencies(
      StormDatabase database,
      PlayerStateReader state,
      InstantSource clock,
      Supplier<UUID> ids,
      Logger logger) {}

  public MiningSignals(Dependencies dependencies) {
    this.database = dependencies.database();
    this.state = dependencies.state();
    this.clock = dependencies.clock();
    this.ids = dependencies.ids();
    this.logger = dependencies.logger();
  }

  private static boolean diamond(Material type) {
    return type == Material.DIAMOND_ORE || type == Material.DEEPSLATE_DIAMOND_ORE;
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void placed(BlockPlaceEvent event) {
    if (!diamond(event.getBlockPlaced().getType())) return;
    placements.add(Position.of(event.getBlockPlaced()));
    if (placements.size() > MAX_PLACEMENTS) placements.remove(placements.iterator().next());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void broken(BlockBreakEvent event) {
    var player = event.getPlayer();
    var block = event.getBlock();
    boolean placed = diamond(block.getType()) && placements.remove(Position.of(block));
    if (!Humans.isHuman(player)
        || player.getGameMode() != GameMode.SURVIVAL
        || !WorldClassifier.isSurvivalCombatWorld(state.worldOf(player), state.inArena(player)))
      return;
    var key = new Key(player.getUniqueId(), block.getWorld().getName());
    var now = clock.instant();
    var sample = pending.computeIfAbsent(key, ignored -> new Sample(player.getName(), now));
    var previous = lastBreak.put(key, now);
    if (previous != null)
      sample.activeMs +=
          Math.max(0, Math.min(MAX_GAP_MS, now.toEpochMilli() - previous.toEpochMilli()));
    sample.ended = now;
    if (diamond(block.getType())) {
      if (placed) sample.placed++;
      else sample.diamond++;
    } else sample.other++;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void quit(PlayerQuitEvent event) {
    flush();
    var player = event.getPlayer().getUniqueId();
    lastBreak.keySet().removeIf(key -> key.player().equals(player));
  }

  /** Capture data on the game thread; SQLite runs asynchronously on its writer. */
  public void flush() {
    var samples = Map.copyOf(pending);
    pending.clear();
    for (var entry : samples.entrySet()) {
      var key = entry.getKey();
      var sample = entry.getValue();
      var eventId = ids.get().toString();
      var _ =
          database
              .write(dsl ->
                  dsl.execute(
                      """
                      INSERT INTO stats_mining_sample
                      (event_id, player_uuid, player_name, world, started_at, ended_at, diamond_ore,
                       other_blocks, active_ms, placed_ore_excluded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                      """,
                      eventId,
                      key.player().toString(),
                      sample.name,
                      key.world(),
                      sample.started.toString(),
                      sample.ended.toString(),
                      sample.diamond,
                      sample.other,
                      sample.activeMs,
                      sample.placed))
              .exceptionally(failure -> {
                logger.error("Could not persist mining sample", failure);
                return 0;
              });
    }
  }
}
