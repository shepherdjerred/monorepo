package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.npcs.adapter.paper.ProfessionSites.Cell;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbientDirector;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Chunk;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Hanging;
import org.bukkit.entity.LivingEntity;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.event.world.ChunkUnloadEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.BoundingBox;
import org.jspecify.annotations.Nullable;

/** Recovery receipts share the saved chunk with their blocks. Access runs on the main thread. */
final class ProfessionRecovery implements Listener {

  private static final String NAMESPACE = "thestorm";
  private static final String PREFIX = "profession_work_";
  private static final int MAX_BLOCKS = 64;

  record Edit(Cell cell, BlockData original, BlockData worked) {}

  record Receipt(long worldDay, List<Edit> edits) {
    Receipt {
      edits = List.copyOf(edits);
    }
  }

  private final Server server;
  private final Protection protection;
  private final ComponentLogger logger;
  private final Set<Chunk> pending = new HashSet<>();

  ProfessionRecovery(Server server, Protection protection, ComponentLogger logger) {
    this.server = server;
    this.protection = protection;
    this.logger = logger;
  }

  void initialize() {
    for (var world : server.getWorlds()) {
      if (!world.getKey().asString().equals(ProfessionSites.WORLD)) continue;
      for (var chunk : world.getLoadedChunks()) track(chunk);
    }
  }

  @EventHandler
  public void onChunkLoad(ChunkLoadEvent event) {
    track(event.getChunk());
  }

  @EventHandler
  public void onChunkUnload(ChunkUnloadEvent event) {
    pending.remove(event.getChunk());
  }

  private void track(Chunk chunk) {
    if (!chunk.getWorld().getKey().asString().equals(ProfessionSites.WORLD)) return;
    if (keys(chunk).stream().anyMatch(key -> hasEdits(read(chunk, key)))) pending.add(chunk);
  }

  long lastWorked(Chunk chunk, String npc) {
    var value = read(chunk, key(npc));
    return value == null ? Long.MIN_VALUE : workDay(value);
  }

  boolean outstanding(Chunk chunk, String npc) {
    return hasEdits(read(chunk, key(npc)));
  }

  void record(Chunk chunk, String npc, long day, List<Edit> changes) {
    write(chunk, key(npc), new Receipt(day, changes));
    pending.add(chunk);
  }

  void tick(boolean restoreEarly) {
    pending.removeIf(chunk -> {
      if (!chunk.isLoaded()) return true;
      var day = AmbientDirector.worldDay(chunk.getWorld().getFullTime());
      var stillPending = false;
      for (var key : keys(chunk)) {
        var value = read(chunk, key);
        if (!hasEdits(value)) continue;
        var data = requireNonNull(value);
        if (!restoreEarly && workDay(data) >= day) {
          stillPending = true;
          continue;
        }
        var saved = decode(chunk, data);
        var remaining = restore(chunk, saved);
        if (remaining.size() != saved.edits().size()) {
          write(chunk, key, new Receipt(saved.worldDay(), remaining));
        }
        stillPending |= !remaining.isEmpty();
      }
      return !stillPending;
    });
  }

  private List<Edit> restore(Chunk chunk, Receipt receipt) {
    var deferred = new ArrayList<Edit>();
    for (var edit : receipt.edits()) {
      var at = block(chunk, edit.cell());
      var current = at.getBlockData();
      if (current.equals(edit.original())) continue;
      if (!current.equals(edit.worked())) {
        logger.warn(
            "NPC resource recovery found changed terrain at {}. Leaving it in place.",
            at.getLocation());
        continue;
      }
      if (!protection.mayWorkSpawnResource(at.getLocation()) || occupied(at)) {
        deferred.add(edit);
        continue;
      }
      if (!at.canPlace(edit.original())) {
        logger.warn(
            "NPC resource recovery cannot place its original block at {}.", at.getLocation());
        continue;
      }
      at.setBlockData(edit.original(), false);
    }
    return deferred;
  }

  private Receipt decode(Chunk chunk, String value) {
    var lines = value.lines().toList();
    if (lines.size() > MAX_BLOCKS + 1)
      throw new IllegalStateException("Oversized profession receipt");
    var edits = new ArrayList<Edit>();
    var cells = new HashSet<Cell>();
    for (var line : lines.subList(1, lines.size())) {
      var fields = line.split("\\t", -1);
      if (fields.length != 5) throw new IllegalStateException("Invalid profession receipt cell");
      var cell =
          new Cell(
              Integer.parseInt(fields[0]),
              Integer.parseInt(fields[1]),
              Integer.parseInt(fields[2]));
      if (cell.chunkX() != chunk.getX()
          || cell.chunkZ() != chunk.getZ()
          || cell.y() < chunk.getWorld().getMinHeight()
          || cell.y() >= chunk.getWorld().getMaxHeight()
          || !cells.add(cell)) {
        throw new IllegalStateException(
            "Profession receipt cell outside its chunk or duplicated: " + cell);
      }
      var original = server.createBlockData(fields[3]);
      var worked = server.createBlockData(fields[4]);
      if (worked.getMaterial() != Material.AIR
          || Arrays.stream(ProfessionSites.Kind.values())
              .noneMatch(kind -> kind.accepts(original))) {
        throw new IllegalStateException("Invalid original or worked NPC resource state at " + cell);
      }
      edits.add(new Edit(cell, original, worked));
    }
    return new Receipt(workDay(value), edits);
  }

  private static long workDay(String value) {
    return Long.parseLong(value.lines().findFirst().orElseThrow());
  }

  private static @Nullable String read(Chunk chunk, NamespacedKey key) {
    return chunk.getPersistentDataContainer().get(key, PersistentDataType.STRING);
  }

  private static boolean hasEdits(@Nullable String value) {
    return value != null && value.indexOf('\n') >= 0;
  }

  private static void write(Chunk chunk, NamespacedKey key, Receipt receipt) {
    var value = new StringBuilder().append(receipt.worldDay());
    for (var edit : receipt.edits()) {
      var cell = edit.cell();
      value
          .append('\n')
          .append(cell.x())
          .append('\t')
          .append(cell.y())
          .append('\t')
          .append(cell.z())
          .append('\t')
          .append(edit.original().getAsString())
          .append('\t')
          .append(edit.worked().getAsString());
    }
    chunk.getPersistentDataContainer().set(key, PersistentDataType.STRING, value.toString());
  }

  private static List<NamespacedKey> keys(Chunk chunk) {
    return chunk.getPersistentDataContainer().getKeys().stream()
        .filter(key -> key.getNamespace().equals(NAMESPACE) && key.getKey().startsWith(PREFIX))
        .toList();
  }

  private static NamespacedKey key(String npc) {
    return new NamespacedKey(NAMESPACE, PREFIX + npc);
  }

  static Block block(Chunk chunk, Cell cell) {
    return chunk.getBlock(Math.floorMod(cell.x(), 16), cell.y(), Math.floorMod(cell.z(), 16));
  }

  static boolean occupied(Block block) {
    return !block
        .getWorld()
        .getNearbyEntities(
            BoundingBox.of(block),
            entity -> entity instanceof LivingEntity || entity instanceof Hanging)
        .isEmpty();
  }
}
