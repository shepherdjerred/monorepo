package com.shepherdjerred.thestorm.reset.adapter.files;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import java.util.stream.Stream;
import org.bukkit.Server;

/** Deletes vanilla's per-player files after the player has disconnected. */
public final class VanillaPlayerReset {

  private final Supplier<List<Path>> worlds;
  private final ComputePool compute;

  public VanillaPlayerReset(Server server, ComputePool compute) {
    this(
        compute,
        () ->
            Stream.concat(
                    server.getWorlds().stream().map(world -> world.getWorldFolder().toPath()),
                    Stream.of(server.getLevelDirectory()))
                .distinct()
                .toList());
  }

  public VanillaPlayerReset(ComputePool compute, List<Path> worlds) {
    this(compute, () -> worlds);
  }

  private VanillaPlayerReset(ComputePool compute, Supplier<List<Path>> worlds) {
    this.compute = compute;
    this.worlds = worlds;
  }

  /** Captures world paths on the main thread, then removes files off-main. */
  public CompletableFuture<Void> erase(UUID player) {
    return erase(worlds.get(), player);
  }

  /** Removes the target's files from the supplied world directories. */
  public CompletableFuture<Void> erase(List<Path> worlds, UUID player) {
    var paths = List.copyOf(worlds);
    return compute.submit(() -> {
      for (var world : paths) {
        erase(world, player);
      }
      return null;
    });
  }

  /** Checks on the compute pool that no vanilla player files remain. */
  public CompletableFuture<Boolean> missing(UUID player) {
    var paths = List.copyOf(worlds.get());
    return compute.submit(() -> {
      for (var world : paths) {
        if (!missing(world, player)) {
          return false;
        }
      }
      return true;
    });
  }

  private static boolean missing(Path world, UUID player) {
    return files(world, player).stream().noneMatch(Files::exists);
  }

  private static void erase(Path world, UUID player) {
    files(world, player).forEach(VanillaPlayerReset::delete);
  }

  /**
   * Every file vanilla keeps for one account. 26.x nests them one folder down; older places are
   * erased too, so nothing left over from an upgrade comes back.
   */
  private static List<Path> files(Path world, UUID player) {
    var data = player + ".dat";
    var json = player + ".json";
    return Stream.of(
            Path.of("players", "data", data),
            Path.of("players", "data", data + "_old"),
            Path.of("players", "stats", json),
            Path.of("players", "advancements", json),
            Path.of("playerdata", data),
            Path.of("playerdata", data + "_old"),
            Path.of("stats", json),
            Path.of("advancements", json))
        .map(world::resolve)
        .toList();
  }

  private static void delete(Path file) {
    try {
      Files.deleteIfExists(file);
    } catch (IOException e) {
      throw new UncheckedIOException("Could not delete player file " + file, e);
    }
  }
}
