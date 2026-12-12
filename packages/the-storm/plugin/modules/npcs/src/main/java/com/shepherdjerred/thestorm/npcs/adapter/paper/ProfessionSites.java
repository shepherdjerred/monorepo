package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.geo.Rotation;
import com.shepherdjerred.thestorm.npcs.domain.geo.Spot;
import com.shepherdjerred.thestorm.npcs.domain.geo.Vec3;
import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import com.shepherdjerred.thestorm.npcs.domain.schedule.TimeOfDay;
import com.shepherdjerred.thestorm.npcs.domain.schedule.TimeRange;
import com.shepherdjerred.thestorm.npcs.domain.work.ProfessionFile;
import com.shepherdjerred.thestorm.npcs.domain.work.ProfessionFile.CellEntry;
import com.shepherdjerred.thestorm.npcs.domain.work.ProfessionFile.JobEntry;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.Tag;
import org.bukkit.block.data.Ageable;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.Waterlogged;

final class ProfessionSites {

  static final String WORLD = "minecraft:overworld";

  // The first resource block is the one the worker faces.
  private static final double REACH_SQUARED = 4.5 * 4.5;

  private ProfessionSites() {}

  enum Kind {
    WHEAT(4),
    TIMBER(64),
    ORE(3);

    private final int limit;

    Kind(int limit) {
      this.limit = limit;
    }

    static Kind parse(String value) {
      return switch (value) {
        case "wheat" -> WHEAT;
        case "timber" -> TIMBER;
        case "ore" -> ORE;
        default -> throw new IllegalArgumentException("unknown profession: " + value);
      };
    }

    boolean accepts(BlockData data) {
      var type = data.getMaterial();
      return switch (this) {
        case WHEAT ->
            type == Material.WHEAT
                && data instanceof Ageable age
                && age.getAge() == age.getMaximumAge();
        case TIMBER -> Tag.LOGS.isTagged(type) || Tag.LEAVES.isTagged(type);
        case ORE ->
            Tag.COAL_ORES.isTagged(type)
                || Tag.COPPER_ORES.isTagged(type)
                || Tag.IRON_ORES.isTagged(type)
                || Tag.GOLD_ORES.isTagged(type)
                || Tag.REDSTONE_ORES.isTagged(type)
                || Tag.LAPIS_ORES.isTagged(type)
                || Tag.DIAMOND_ORES.isTagged(type)
                || Tag.EMERALD_ORES.isTagged(type);
      };
    }
  }

  record Cell(int x, int y, int z) {
    int chunkX() {
      return Math.floorDiv(x, 16);
    }

    int chunkZ() {
      return Math.floorDiv(z, 16);
    }

    Vec3 center() {
      return new Vec3(x + 0.5, y + 0.5, z + 0.5);
    }
  }

  record Resource(Cell cell, BlockData original) {}

  record Job(Spot station, TimeRange shift, List<Resource> resources) {
    Cell anchor() {
      return resources.getFirst().cell();
    }
  }

  static Map<String, Job> compile(Server server, Content content, ProfessionFile file) {
    var jobs = new HashMap<String, Job>();
    var claimed = new HashSet<Cell>();
    for (var entry : file.jobs().entrySet()) {
      var id = entry.getKey();
      try {
        var npc = content.npc(id).orElseThrow(() -> new IllegalArgumentException("unknown worker"));
        if (!(npc.mount() instanceof Mount.None)
            || !npc.home().world().equals(WORLD)
            || npc.roles().contains("guard")) {
          throw new IllegalArgumentException("workers must be unmounted Overworld civilians");
        }
        jobs.put(id, compileJob(server, entry.getValue(), claimed));
      } catch (IllegalArgumentException exception) {
        throw new IllegalArgumentException(
            "Invalid NPC profession for " + id + ": " + exception.getMessage(), exception);
      }
    }
    return Map.copyOf(jobs);
  }

  private static Job compileJob(Server server, JobEntry entry, Set<Cell> claimed) {
    var station = entry.station();
    if (!station.world().equals(WORLD)) {
      throw new IllegalArgumentException("the standing point must be in " + WORLD);
    }
    var position = new Vec3(station.x(), station.y(), station.z());
    var facing = new Rotation(station.yaw(), station.pitch());
    var shift = new TimeRange(time(entry.from()), time(entry.to()));
    if (shift.from().compareTo(TimeOfDay.of(6, 0)) < 0
        || shift.to().compareTo(TimeOfDay.of(20, 0)) > 0
        || shift.from().compareTo(shift.to()) >= 0) {
      throw new IllegalArgumentException("the work shift must be within 06:00–20:00");
    }
    var kind = Kind.parse(entry.kind());
    if (entry.blocks().isEmpty() || entry.blocks().size() > kind.limit) {
      throw new IllegalArgumentException("expected one to " + kind.limit + " resource blocks");
    }
    var resources =
        entry.blocks().stream().map(cell -> compileResource(server, kind, cell, claimed)).toList();
    var first = resources.getFirst();
    var anchor = first.cell();
    var eye = position.plus(new Vec3(0, 1.62, 0));
    var distance = eye.distance(anchor.center());
    if (distance * distance > REACH_SQUARED
        || (kind == Kind.TIMBER && !Tag.LOGS.isTagged(first.original().getMaterial()))
        || resources.stream()
            .anyMatch(resource ->
                resource.cell().chunkX() != anchor.chunkX()
                    || resource.cell().chunkZ() != anchor.chunkZ())) {
      throw new IllegalArgumentException(
          "work must start at a reachable resource and affect one chunk");
    }
    return new Job(new Spot(WORLD, position, facing), shift, resources);
  }

  private static Resource compileResource(
      Server server, Kind kind, CellEntry cell, Set<Cell> claimed) {
    var block = new Cell(cell.x(), cell.y(), cell.z());
    if (cell.y() < -64 || cell.y() >= 320 || !claimed.add(block)) {
      throw new IllegalArgumentException("invalid or overlapping work block: " + block);
    }
    var state = server.createBlockData(cell.expected());
    if (!kind.accepts(state)
        || !state.getAsString().equals(cell.expected())
        || (state instanceof Waterlogged wet && wet.isWaterlogged())) {
      throw new IllegalArgumentException(
          "expected a complete, dry resource state: " + cell.expected());
    }
    return new Resource(block, state);
  }

  private static TimeOfDay time(String text) {
    return TimeOfDay.parse(text)
        .fold(
            value -> value,
            error -> {
              throw new IllegalArgumentException(error);
            });
  }
}
