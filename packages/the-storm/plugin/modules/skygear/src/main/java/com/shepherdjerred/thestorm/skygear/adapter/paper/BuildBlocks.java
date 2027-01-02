package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.BlockChanges.Update;
import com.shepherdjerred.thestorm.skygear.domain.Cell;
import com.shepherdjerred.thestorm.skygear.domain.Deployment;
import com.shepherdjerred.thestorm.skygear.domain.DeploymentBook;
import com.shepherdjerred.thestorm.skygear.domain.Piece;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.bukkit.Chunk;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.LivingEntity;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.BoundingBox;

/**
 * The blocks of bridges and vents. Each chunk notes which blocks in it are whose, in data saved
 * together with those blocks. A chunk that was unloaded, or that a crash took back in time, is put
 * right from that note and the {@link DeploymentBook} when it loads. Main thread only.
 */
final class BuildBlocks {

  private static final String ACTOR = "#storm-skygear";
  private static final String NOTE = "skygear_built_";

  private final GearRuntime runtime;
  private final BlockChanges changes;
  private final DeploymentBook book = new DeploymentBook();

  BuildBlocks(GearRuntime runtime, BlockChanges changes) {
    this.runtime = runtime;
    this.changes = changes;
  }

  DeploymentBook book() {
    return book;
  }

  /** Whether every piece would go into open air that nobody stands in. */
  boolean free(World world, List<Piece> pieces) {
    return pieces.stream().allMatch(piece -> open(world, piece.at()))
        && world.getNearbyEntities(around(pieces), LivingEntity.class::isInstance).stream()
            .allMatch(entity ->
                pieces.stream().noneMatch(piece -> box(piece).overlaps(entity.getBoundingBox())));
  }

  /** Whether {@code at} is air in a loaded chunk inside the world. */
  static boolean open(World world, Cell at) {
    return at.y() >= world.getMinHeight()
        && at.y() < world.getMaxHeight()
        && world.isChunkLoaded(at.chunkX(), at.chunkZ())
        && GearRuntime.block(world, at).getType().isAir();
  }

  private static BoundingBox box(Piece piece) {
    var at = piece.at();
    return new BoundingBox(at.x(), at.y(), at.z(), at.x() + 1, at.y() + 1, at.z() + 1);
  }

  private static BoundingBox around(List<Piece> pieces) {
    return pieces.stream().map(BuildBlocks::box).reduce(BoundingBox::union).orElseThrow();
  }

  /** Whether a player stands on the bridge {@code built} and would fall without it. */
  boolean occupied(Deployment built) {
    var world = runtime.server().getWorld(built.site().world());
    if (world == null || !built.kind().isBridge()) {
      return false;
    }
    var pieces = built.site().pieces();
    return world.getPlayers().stream()
        .filter(player -> player.getBoundingBox().overlaps(around(pieces).expand(0, 0.1, 0)))
        .anyMatch(player ->
            pieces.stream()
                .anyMatch(piece -> box(piece).expand(0, 0.1, 0).overlaps(player.getBoundingBox())));
  }

  /** Puts up {@code built} in every loaded chunk; the others follow when they load. */
  void place(World world, Deployment built) {
    chunks(world, built).forEach(chunk -> place(chunk, built));
  }

  /** Takes {@code built} down in every loaded chunk; the others follow when they load. */
  void clear(Deployment built) {
    var world = runtime.server().getWorld(built.site().world());
    if (world != null) {
      chunks(world, built).forEach(this::reconcile);
    }
  }

  private static List<Chunk> chunks(World world, Deployment built) {
    var seen = new HashSet<Long>();
    var chunks = new ArrayList<Chunk>();
    for (var piece : built.site().pieces()) {
      var x = piece.at().chunkX();
      var z = piece.at().chunkZ();
      if (seen.add(Chunk.getChunkKey(x, z)) && world.isChunkLoaded(x, z)) {
        chunks.add(world.getChunkAt(x, z));
      }
    }
    return chunks;
  }

  private void place(Chunk chunk, Deployment built) {
    var world = chunk.getWorld();
    var pieces =
        built.in(chunk.getX(), chunk.getZ()).stream()
            .filter(piece -> open(world, piece.at()))
            .toList();
    var updates =
        pieces.stream()
            .map(piece ->
                new Update(GearRuntime.block(world, piece.at()), runtime.data(piece.data()), false))
            .toList();
    changes.prepare(ACTOR, updates).apply();
    chunk
        .getPersistentDataContainer()
        .set(note(built.id()), PersistentDataType.STRING, Piece.write(pieces));
  }

  /** Makes {@code chunk} agree with the book. */
  void reconcile(Chunk chunk) {
    var world = chunk.getWorld();
    var here =
        book.in(world.getName(), chunk.getX(), chunk.getZ()).stream()
            .filter(built -> built.site().worldId().equals(world.getUID()))
            .toList();
    var data = chunk.getPersistentDataContainer();
    for (var key : List.copyOf(data.getKeys())) {
      if (isNote(key) && here.stream().noneMatch(built -> note(built.id()).equals(key))) {
        remove(world, Piece.read(Objects.requireNonNull(data.get(key, PersistentDataType.STRING))));
        data.remove(key);
      }
    }
    for (var built : here) {
      if (!data.has(note(built.id()))) {
        place(chunk, built);
      }
    }
  }

  private void remove(World world, List<Piece> pieces) {
    var air = Material.AIR.createBlockData();
    var updates =
        pieces.stream()
            .filter(piece -> isStill(GearRuntime.block(world, piece.at()), piece))
            .map(piece -> new Update(GearRuntime.block(world, piece.at()), air, true))
            .toList();
    changes.prepare(ACTOR + "-down", updates).apply();
  }

  /** A fence's sides change with its neighbours, so only the material must match. */
  private boolean isStill(Block block, Piece piece) {
    return block.getType() == runtime.data(piece.data()).getMaterial();
  }

  private static boolean isNote(NamespacedKey key) {
    return key.getNamespace().equals("thestorm") && key.getKey().startsWith(NOTE);
  }

  private static NamespacedKey note(UUID id) {
    return GearRuntime.key(NOTE + id);
  }
}
