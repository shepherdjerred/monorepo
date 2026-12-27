package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.Door;
import com.shepherdjerred.thestorm.seasonal.domain.DoorRules;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Color;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Display;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.event.world.ChunkUnloadEvent;
import org.bukkit.persistence.PersistentDataType;

/**
 * Floating non-persistent {@link TextDisplay} beacons above unlocked seasonal doors. Never saved
 * with the world, never alters blocks, and hidden per-player as soon as they open that door.
 */
final class DoorDisplays implements Listener {

  private static final double HIGH_FLOAT_HEIGHT = 2.15;
  private static final double EYE_FLOAT_HEIGHT = 1.65;
  private static final double FRONT_OFFSET = 0.85;
  private static final List<BlockFace> CARDINALS =
      List.of(BlockFace.NORTH, BlockFace.SOUTH, BlockFace.EAST, BlockFace.WEST);
  private static final int DISPLAY_VIEW_RANGE_SCALE = 1;

  private final SeasonalRuntime runtime;
  private final NamespacedKey key;
  private final Map<String, Marker> spawned = new HashMap<>();
  private final Map<UUID, Set<String>> opened = new HashMap<>();

  private record Spot(
      SeasonalRuntime.Active<Activity.Doors> activity, int index, Door door, String period) {
    String tag() {
      return DoorDisplays.tag(activity.ref(), period, index);
    }
  }

  private record Marker(Spot spot, TextDisplay display) {
    boolean valid() {
      return display.isValid();
    }

    void remove() {
      display.remove();
    }
  }

  DoorDisplays(SeasonalRuntime runtime) {
    this.runtime = runtime;
    this.key = new NamespacedKey(runtime.plugin(), "seasonal_door");
  }

  static String tag(ActivityRef ref, String period, int doorIndex) {
    return ref.eventId()
        + "/"
        + ref.year()
        + "/"
        + ref.activityId()
        + "/"
        + period
        + "/"
        + doorIndex;
  }

  /** Spawns markers for all currently unlocked doors in loaded chunks and removes stale ones. */
  void reconcile() {
    var wanted = new HashMap<String, Spot>();
    unlockedSpots().forEach(spot -> wanted.put(spot.tag(), spot));
    spawned
        .entrySet()
        .removeIf(entry -> {
          if (wanted.containsKey(entry.getKey()) && entry.getValue().valid()) {
            return false;
          }
          entry.getValue().remove();
          return true;
        });
    var world = runtime.plugin().getServer().getWorld(runtime.config().mainWorld());
    if (world == null) {
      return;
    }
    var spawn = world.getSpawnLocation();
    for (var spot : wanted.values()) {
      var x = spawn.getBlockX() + spot.door().east();
      var z = spawn.getBlockZ() + spot.door().south();
      if (world.isChunkLoaded(x >> 4, z >> 4)) {
        ensure(world, spot);
      }
    }
  }

  /** Removes every door marker (kill switch off or module stopping). */
  void clear() {
    spawned.values().forEach(Marker::remove);
    spawned.clear();
  }

  /** Loads doors {@code player} already opened in the current period and hides their markers. */
  void load(Player player) {
    var today = runtime.today();
    var playerId = player.getUniqueId();
    for (var active : runtime.active(Activity.Doors.class)) {
      var period = DoorRules.period(active.activity().schedule(), today);
      var _ =
          runtime
              .store()
              .visitedDoors(playerId, active.ref(), period)
              .whenCompleteAsync(
                  (indices, failure) -> {
                    if (failure != null) {
                      runtime
                          .logger()
                          .error("Seasonal door visits could not be loaded for display", failure);
                      return;
                    }
                    if (!player.isOnline()) {
                      return;
                    }
                    for (var index : indices) {
                      hide(player, tag(active.ref(), period, index));
                    }
                  },
                  runtime.scheduler().mainThread());
    }
  }

  /** Immediately hides {@code doorIndex}'s marker from {@code player} after they open it. */
  void markOpened(Player player, ActivityRef ref, String period, int doorIndex) {
    hide(player, tag(ref, period, doorIndex));
  }

  void forget(Player player) {
    opened.remove(player.getUniqueId());
  }

  @EventHandler
  public void onChunkLoad(ChunkLoadEvent event) {
    var chunk = event.getChunk();
    if (!chunk.getWorld().getName().equals(runtime.config().mainWorld())) {
      return;
    }
    var spawn = chunk.getWorld().getSpawnLocation();
    for (var spot : unlockedSpots()) {
      var x = spawn.getBlockX() + spot.door().east();
      var z = spawn.getBlockZ() + spot.door().south();
      if ((x >> 4) == chunk.getX() && (z >> 4) == chunk.getZ()) {
        ensure(chunk.getWorld(), spot);
      }
    }
  }

  @EventHandler
  public void onChunkUnload(ChunkUnloadEvent event) {
    var chunk = event.getChunk();
    if (!chunk.getWorld().getName().equals(runtime.config().mainWorld())) {
      return;
    }
    var spawn = chunk.getWorld().getSpawnLocation();
    spawned
        .values()
        .removeIf(marker -> {
          var door = marker.spot().door();
          var x = spawn.getBlockX() + door.east();
          var z = spawn.getBlockZ() + door.south();
          if ((x >> 4) == chunk.getX() && (z >> 4) == chunk.getZ()) {
            marker.remove();
            return true;
          }
          return false;
        });
  }

  private List<Spot> unlockedSpots() {
    var today = runtime.today();
    return runtime.active(Activity.Doors.class).stream()
        .flatMap(active -> {
          var doors = active.activity().doors();
          var schedule = active.activity().schedule();
          var occurrence = active.running().occurrence();
          var period = DoorRules.period(schedule, today);
          return java.util.stream.IntStream.range(0, doors.size())
              .filter(index -> DoorRules.unlocked(schedule, occurrence, index, today))
              .mapToObj(index -> new Spot(active, index, doors.get(index), period));
        })
        .toList();
  }

  private void ensure(World world, Spot spot) {
    var tag = spot.tag();
    var existing = spawned.get(tag);
    if (existing != null && existing.valid()) {
      return;
    }
    if (existing != null) {
      existing.remove();
    }
    var spawn = world.getSpawnLocation();
    var at =
        displayLocation(
            world,
            spawn.getBlockX() + spot.door().east(),
            spawn.getBlockY() + spot.door().up(),
            spawn.getBlockZ() + spot.door().south());
    var label = spot.door().displayLabel(spot.index() + 1);
    var text =
        Component.text(
                SeasonalCopy.doorDisplayReady(label), NamedTextColor.GOLD, TextDecoration.BOLD)
            .appendNewline()
            .append(Component.text(SeasonalCopy.doorDisplaySubtitle(), NamedTextColor.AQUA));
    var display =
        world.spawn(
            at,
            TextDisplay.class,
            entity -> {
              entity.text(text);
              entity.setBillboard(Display.Billboard.CENTER);
              entity.setSeeThrough(false);
              entity.setShadowed(true);
              entity.setDefaultBackground(false);
              entity.setBackgroundColor(Color.fromARGB(160, 12, 24, 38));
              entity.setViewRange(DISPLAY_VIEW_RANGE_SCALE);
              entity.setPersistent(false);
              entity.getPersistentDataContainer().set(key, PersistentDataType.STRING, tag);
            });
    spawned.put(tag, new Marker(spot, display));
    opened.forEach((playerId, tags) -> {
      if (tags.contains(tag)) {
        var online = runtime.plugin().getServer().getPlayer(playerId);
        if (online != null) {
          online.hideEntity(runtime.plugin(), display);
        }
      }
    });
  }

  private static Location displayLocation(World world, int doorX, int doorY, int doorZ) {
    var candidates =
        world.getBlockAt(doorX, doorY, doorZ).getBlockData()
                instanceof org.bukkit.block.data.type.Door doorData
            ? List.of(doorData.getFacing(), doorData.getFacing().getOppositeFace())
            : CARDINALS;
    BlockFace best = null;
    int bestScore = Integer.MIN_VALUE;
    for (var face : candidates) {
      int nx = doorX + face.getModX();
      int nz = doorZ + face.getModZ();
      var head = world.getBlockAt(nx, doorY + 1, nz);
      if (!head.isPassable()) {
        continue;
      }
      var above = world.getBlockAt(nx, doorY + 2, nz);
      int score = head.getLightFromSky() * 4 + (above.isPassable() ? 2 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = face;
      }
    }
    if (best != null) {
      int nx = doorX + best.getModX();
      int nz = doorZ + best.getModZ();
      double height =
          world.getBlockAt(nx, doorY + 2, nz).isPassable() ? HIGH_FLOAT_HEIGHT : EYE_FLOAT_HEIGHT;
      return new Location(
          world,
          doorX + 0.5 + best.getModX() * FRONT_OFFSET,
          doorY + height,
          doorZ + 0.5 + best.getModZ() * FRONT_OFFSET);
    }
    double fallbackHeight =
        world.getBlockAt(doorX, doorY + 2, doorZ).isPassable()
            ? HIGH_FLOAT_HEIGHT
            : EYE_FLOAT_HEIGHT;
    return new Location(world, doorX + 0.5, doorY + fallbackHeight, doorZ + 0.5);
  }

  private void hide(Player player, String tag) {
    opened.computeIfAbsent(player.getUniqueId(), ignored -> new HashSet<>()).add(tag);
    var marker = spawned.get(tag);
    if (marker != null && marker.valid()) {
      player.hideEntity(runtime.plugin(), marker.display());
    }
  }
}
