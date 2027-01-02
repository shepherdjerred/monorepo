package com.shepherdjerred.thestorm.essentials.adapter.files;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.core.nbt.NbtReader;
import com.shepherdjerred.thestorm.core.snapshot.PlayerDataFiles;
import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.zip.GZIPInputStream;
import org.jspecify.annotations.Nullable;

/**
 * The single respawn stored in a player's saved data. The native 26.2/26.3 codec flattens {@code
 * ServerPlayer.RespawnConfig} into dimension, pos, yaw, pitch, and forced fields.
 */
public final class SavedRespawn {

  private SavedRespawn() {}

  /** A respawn block and the facing vanilla stored with it. */
  public record Spot(String dimension, int x, int y, int z, float yaw) {
    public Spot {
      if (dimension.isBlank()) {
        throw new IllegalArgumentException("dimension must not be blank");
      }
      if (!Float.isFinite(yaw)) {
        throw new IllegalArgumentException("yaw must be finite");
      }
    }
  }

  /** One player file that contained a respawn. */
  public record Found(UUID player, Spot spot) {}

  /** A player file whose respawn could not be read. */
  public record Problem(String file, Throwable failure) {}

  /**
   * What a directory of player files says.
   *
   * @param found every respawn
   * @param worlds the id of the world each player was last saved in
   * @param problems the files that could not be read
   */
  public record Scan(List<Found> found, Map<UUID, UUID> worlds, List<Problem> problems) {}

  /** All directory discovery and reading run on the compute pool. */
  public static CompletableFuture<Scan> load(Path level, ComputePool compute) {
    return compute.submit(() -> {
      try {
        var files =
            PlayerDataFiles.locate(level)
                .orElseThrow(() -> new IOException("No player-data folder under " + level));
        return readAll(files.directory());
      } catch (IOException failure) {
        throw new UncheckedIOException(failure);
      }
    });
  }

  static Scan readAll(Path directory) throws IOException {
    var found = new ArrayList<Found>();
    var worlds = new HashMap<UUID, UUID>();
    var problems = new ArrayList<Problem>();
    try (var files = Files.newDirectoryStream(directory)) {
      for (var file : files) {
        var player = owner(file);
        if (player.isEmpty()) {
          continue;
        }
        var id = player.orElseThrow();
        try {
          var root = decode(file);
          world(root).ifPresent(world -> worlds.put(id, world));
          read(root).ifPresent(spot -> found.add(new Found(id, spot)));
        } catch (UncheckedIOException | IllegalStateException failure) {
          problems.add(new Problem(file.toString(), failure));
        }
      }
    }
    return new Scan(List.copyOf(found), Map.copyOf(worlds), List.copyOf(problems));
  }

  /** Whose file this is; empty when it is not a player file. */
  private static Optional<UUID> owner(Path file) {
    var name = file.getFileName().toString();
    if (!name.endsWith(".dat")) {
      return Optional.empty();
    }
    try {
      return Optional.of(UUID.fromString(name.substring(0, name.length() - 4)));
    } catch (IllegalArgumentException ignored) {
      return Optional.empty();
    }
  }

  /** The respawn in {@code file}, or empty when the player has never set one. */
  static Optional<Spot> read(Path file) {
    return read(decode(file));
  }

  private static Map<String, Object> decode(Path file) {
    try (var in =
        new DataInputStream(
            new BufferedInputStream(new GZIPInputStream(Files.newInputStream(file))))) {
      var root = NbtReader.readRoot(in);
      if (in.read() != -1) {
        throw new IOException("data follows the root compound");
      }
      return root;
    } catch (IOException failure) {
      throw new UncheckedIOException("could not read saved player data " + file, failure);
    }
  }

  /** The id Paper saved for the world the player was in; empty in files from before Paper. */
  static Optional<UUID> world(Map<String, Object> root) {
    return root.get("WorldUUIDMost") instanceof Long most
            && root.get("WorldUUIDLeast") instanceof Long least
        ? Optional.of(new UUID(most, least))
        : Optional.empty();
  }

  /** The respawn in a decoded player file, or empty when {@code respawn} is absent. */
  static Optional<Spot> read(Map<String, Object> root) {
    if (!root.containsKey("respawn")) {
      return Optional.empty();
    }
    var data = compound(root.get("respawn"), "respawn");
    var pos = coordinates(required(data, "pos"));
    return Optional.of(
        new Spot(
            dimension(required(data, "dimension")),
            pos[0],
            pos[1],
            pos[2],
            yaw(required(data, "yaw"))));
  }

  private static Object required(Map<String, Object> compound, String field) {
    var value = compound.get(field);
    if (value == null) {
      throw new IllegalStateException(field + " is missing");
    }
    return value;
  }

  private static Map<String, Object> compound(@Nullable Object value, String field) {
    if (!(value instanceof Map<?, ?> raw)) {
      throw new IllegalStateException(field + " is not a compound");
    }
    var compound = new java.util.LinkedHashMap<String, Object>();
    for (var entry : raw.entrySet()) {
      if (!(entry.getKey() instanceof String name)) {
        throw new IllegalStateException(field + " has a non-string name");
      }
      compound.put(name, entry.getValue());
    }
    return compound;
  }

  private static String dimension(@Nullable Object value) {
    if (!(value instanceof String text) || text.isBlank()) {
      throw new IllegalStateException("dimension is not a world key");
    }
    return text;
  }

  private static int[] coordinates(@Nullable Object value) {
    if (!(value instanceof int[] coords) || coords.length != 3) {
      throw new IllegalStateException("pos is not a block position");
    }
    return coords;
  }

  private static float yaw(@Nullable Object value) {
    if (!(value instanceof Float number) || !Float.isFinite(number)) {
      throw new IllegalStateException("yaw is not a finite float");
    }
    return number;
  }
}
