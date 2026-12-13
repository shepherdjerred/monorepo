package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.seasonal.domain.FountainLayout;
import com.shepherdjerred.thestorm.seasonal.domain.FountainProtocol.State;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.bukkit.Chunk;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Hanging;
import org.bukkit.entity.Player;
import org.bukkit.entity.Vehicle;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.bukkit.util.BoundingBox;
import org.jspecify.annotations.Nullable;

/** The two reviewed world states and the chunk-local recovery markers. Main thread only. */
final class FountainWorld {

  private final World world;
  private final Map<ChunkPosition, List<Cell>> cells;
  private final BoundingBox bounds;
  private final NamespacedKey marker;
  private final String changing;
  private final String lantern;

  record ChunkPosition(int x, int z) {}

  private record Cell(FountainLayout.Point position, BlockData fountain, BlockData lantern) {
    BlockData target(boolean lit) {
      return lit ? lantern : fountain;
    }
  }

  private record Placement(Block block, BlockData target) {}

  private record Edit(Chunk chunk, List<Cell> cells, List<Placement> changes) {}

  FountainWorld(Plugin plugin, World world, FountainLayout layout) {
    this.world = world;
    var first = layout.first();
    var last = layout.last();
    if (!world.getName().equals(layout.world())
        || first.y() < world.getMinHeight()
        || last.y() >= world.getMaxHeight()) {
      throw new IllegalArgumentException(
          "seasonal fountain snapshot is outside its authored world");
    }
    this.bounds =
        new BoundingBox(
            first.x(), first.y(), first.z(), last.x() + 1.0, last.y() + 1.0, last.z() + 1.0);
    this.cells = groupCells(plugin, layout);
    this.marker = new NamespacedKey(plugin, "winter_vigil_fountain");
    var fingerprint = fingerprint(layout);
    this.changing = "changing:" + fingerprint;
    this.lantern = "lantern:" + fingerprint;
  }

  private static Map<ChunkPosition, List<Cell>> groupCells(Plugin plugin, FountainLayout layout) {
    var palette = layout.palette().stream().map(plugin.getServer()::createBlockData).toList();
    var groups = new HashMap<ChunkPosition, List<Cell>>();
    var start = layout.first();
    var width = layout.last().x() - start.x() + 1;
    var depth = layout.last().z() - start.z() + 1;
    for (var index = 0; index < layout.fountain().size(); index++) {
      var strip = index / width;
      var x = start.x() + index % width;
      var z = start.z() + strip % depth;
      var y = start.y() + strip / depth;
      var cell =
          new Cell(
              new FountainLayout.Point(x, y, z),
              palette.get(layout.fountain().get(index)),
              palette.get(layout.lantern().get(index)));
      groups.computeIfAbsent(new ChunkPosition(x >> 4, z >> 4), _ -> new ArrayList<>()).add(cell);
    }
    return groups;
  }

  World world() {
    return world;
  }

  Set<ChunkPosition> chunks() {
    return cells.keySet();
  }

  State apply(boolean lit) {
    var edits = new ArrayList<Edit>();
    for (var entry : cells.entrySet()) {
      var position = entry.getKey();
      if (!world.isChunkLoaded(position.x(), position.z())) {
        return State.DEFERRED;
      }
      var chunk = world.getChunkAt(position.x(), position.z());
      var changes = inspect(chunk, entry.getValue(), lit);
      if (changes == null) {
        return State.DRIFT;
      }
      if (!changes.isEmpty() || !settled(chunk, lit)) {
        edits.add(new Edit(chunk, entry.getValue(), changes));
      }
    }
    if (edits.isEmpty()) {
      return State.UNCHANGED;
    }
    if (!world
        .getNearbyEntities(
            bounds,
            entity ->
                entity instanceof Player || entity instanceof Hanging || entity instanceof Vehicle)
        .isEmpty()) {
      return State.DEFERRED;
    }
    edits.forEach(this::write);
    edits.forEach(edit -> verifyTarget(edit, lit));
    edits.forEach(edit -> settle(edit.chunk(), lit));
    return lit ? State.PLACED : State.RESTORED;
  }

  /** Reads the entire prism before writing so drift anywhere blocks the whole transition. */
  private @Nullable List<Placement> inspect(Chunk chunk, List<Cell> chunkCells, boolean lit) {
    var data = chunk.getPersistentDataContainer();
    if (data.has(marker) && !data.has(marker, PersistentDataType.STRING)) {
      return null;
    }
    var owned = data.get(marker, PersistentDataType.STRING);
    if (owned != null && !changing.equals(owned) && !lantern.equals(owned)) {
      return null;
    }
    for (var tile : chunk.getTileEntities(false)) {
      if (bounds.contains(tile.getX(), tile.getY(), tile.getZ())) {
        return null;
      }
    }
    var changes = new ArrayList<Placement>();
    for (var cell : chunkCells) {
      var at = cell.position();
      var block = chunk.getBlock(at.x() & 15, at.y(), at.z() & 15);
      var actual = block.getBlockData();
      if (!actual.equals(cell.target(lantern.equals(owned)))
          && !(changing.equals(owned) && actual.equals(cell.lantern()))) {
        return null;
      }
      var target = cell.target(lit);
      if (!actual.equals(target)) {
        changes.add(new Placement(block, target));
      }
    }
    return changes;
  }

  private boolean settled(Chunk chunk, boolean lit) {
    var previous = chunk.getPersistentDataContainer().get(marker, PersistentDataType.STRING);
    return lit ? lantern.equals(previous) : previous == null;
  }

  private void write(Edit edit) {
    // The marker and its blocks are serialized in the same chunk. Mixed cells are accepted only
    // for an interrupted change carrying this exact snapshot's fingerprint.
    edit.chunk().getPersistentDataContainer().set(marker, PersistentDataType.STRING, changing);
    edit.changes().forEach(change -> change.block().setBlockData(change.target(), false));
  }

  private void verifyTarget(Edit edit, boolean lit) {
    var changes = inspect(edit.chunk(), edit.cells(), lit);
    if (changes == null || !changes.isEmpty()) {
      throw new IllegalStateException(
          "seasonal fountain write did not reach the reviewed snapshot");
    }
  }

  private void settle(Chunk chunk, boolean lit) {
    var data = chunk.getPersistentDataContainer();
    if (lit) {
      data.set(marker, PersistentDataType.STRING, lantern);
    } else {
      data.remove(marker);
    }
  }

  private static String fingerprint(FountainLayout layout) {
    try {
      var digest = MessageDigest.getInstance("SHA-256");
      return HexFormat.of()
          .formatHex(digest.digest(layout.toString().getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException impossible) {
      throw new IllegalStateException("SHA-256 is required by Java", impossible);
    }
  }
}
