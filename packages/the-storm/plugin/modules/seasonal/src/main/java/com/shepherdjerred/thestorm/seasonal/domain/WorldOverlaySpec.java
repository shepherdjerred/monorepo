package com.shepherdjerred.thestorm.seasonal.domain;

import java.time.LocalDate;
import java.util.List;
import java.util.Objects;

/**
 * A reversible seasonal world overlay (such as Spawn winter snow + biome shift or festive holiday
 * props). Each overlay carries exact original and overlay states for every edited block and biome
 * column, plus hard exclusion boxes that it must never overlap.
 */
public record WorldOverlaySpec(
    String id,
    String world,
    boolean enabled,
    String firstDay,
    String lastDay,
    boolean thawNaturalSnow,
    Box bounds,
    List<NamedBox> exclusions,
    List<String> palette,
    List<BlockDelta> blocks,
    List<String> biomePalette,
    List<BiomeColumn> biomes) {

  public WorldOverlaySpec {
    Objects.requireNonNull(id, "id");
    Objects.requireNonNull(world, "world");
    Objects.requireNonNull(firstDay, "firstDay");
    Objects.requireNonNull(lastDay, "lastDay");
    Objects.requireNonNull(bounds, "bounds");
    exclusions = List.copyOf(exclusions);
    palette = List.copyOf(palette);
    blocks = List.copyOf(blocks);
    biomePalette = List.copyOf(biomePalette);
    biomes = List.copyOf(biomes);
    if (!id.matches("[a-z][a-z0-9_-]{0,47}")) {
      throw new IllegalArgumentException("invalid seasonal overlay id: " + id);
    }
    if (world.isBlank()) {
      throw new IllegalArgumentException("overlay world must not be blank");
    }
    AnnualWindow.parse(firstDay, lastDay);
    for (var block : blocks) {
      if (block.original() < 0
          || block.original() >= palette.size()
          || block.overlay() < 0
          || block.overlay() >= palette.size()) {
        throw new IllegalArgumentException(
            "overlay " + id + " block palette index out of bounds at " + block);
      }
      if (!bounds.contains(block.x(), block.y(), block.z())) {
        throw new IllegalArgumentException("overlay " + id + " block outside bounds: " + block);
      }
      for (var exclusion : exclusions) {
        if (exclusion.box().contains(block.x(), block.y(), block.z())) {
          throw new IllegalArgumentException(
              "overlay " + id + " block overlaps exclusion " + exclusion.name() + ": " + block);
        }
      }
    }
    for (var column : biomes) {
      if (column.original() < 0
          || column.original() >= biomePalette.size()
          || column.overlay() < 0
          || column.overlay() >= biomePalette.size()) {
        throw new IllegalArgumentException(
            "overlay " + id + " biome palette index out of bounds at " + column);
      }
      if (!bounds.containsHorizontal(column.x(), column.z())) {
        throw new IllegalArgumentException(
            "overlay " + id + " biome column outside bounds: " + column);
      }
      for (var exclusion : exclusions) {
        if (exclusion
            .box()
            .intersectsColumn(column.x(), column.z(), column.minY(), column.maxY())) {
          throw new IllegalArgumentException(
              "overlay "
                  + id
                  + " biome column overlaps exclusion "
                  + exclusion.name()
                  + ": "
                  + column);
        }
      }
    }
  }

  public AnnualWindow window() {
    return AnnualWindow.parse(firstDay, lastDay);
  }

  public boolean activeOn(LocalDate day) {
    return window().contains(day);
  }

  public boolean isExcluded(int x, int y, int z) {
    for (var exclusion : exclusions) {
      if (exclusion.box().contains(x, y, z)) {
        return true;
      }
    }
    return false;
  }

  public record Box(int minX, int minY, int minZ, int maxX, int maxY, int maxZ) {
    public Box {
      if (minX > maxX || minY > maxY || minZ > maxZ) {
        throw new IllegalArgumentException("invalid box: min > max");
      }
    }

    public boolean contains(int x, int y, int z) {
      return x >= minX && x <= maxX && y >= minY && y <= maxY && z >= minZ && z <= maxZ;
    }

    public boolean containsHorizontal(int x, int z) {
      return x >= minX && x <= maxX && z >= minZ && z <= maxZ;
    }

    public boolean intersectsColumn(int x, int z, int colMinY, int colMaxY) {
      int cellMinX = Math.floorDiv(x, 4) * 4;
      int cellMaxX = cellMinX + 3;
      int cellMinZ = Math.floorDiv(z, 4) * 4;
      int cellMaxZ = cellMinZ + 3;
      int cellMinY = Math.floorDiv(colMinY, 4) * 4;
      int cellMaxY = Math.floorDiv(colMaxY, 4) * 4 + 3;
      return cellMaxX >= minX
          && cellMinX <= maxX
          && cellMaxZ >= minZ
          && cellMinZ <= maxZ
          && cellMaxY >= minY
          && cellMinY <= maxY;
    }
  }

  public record NamedBox(String name, Box box) {
    public NamedBox {
      if (name == null || name.isBlank()) {
        throw new IllegalArgumentException("exclusion name must not be blank");
      }
      Objects.requireNonNull(box, "box");
    }
  }

  public record BlockDelta(int x, int y, int z, int original, int overlay) {}

  public record BiomeColumn(int x, int z, int minY, int maxY, int original, int overlay) {
    public BiomeColumn {
      if (minY > maxY) {
        throw new IllegalArgumentException("invalid biome column y range");
      }
    }
  }
}
