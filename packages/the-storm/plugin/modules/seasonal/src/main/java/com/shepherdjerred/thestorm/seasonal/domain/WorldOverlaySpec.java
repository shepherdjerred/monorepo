package com.shepherdjerred.thestorm.seasonal.domain;

import java.time.LocalDate;
import java.util.List;
import java.util.Objects;

/**
 * A reversible seasonal world overlay (such as Spawn winter snow + biome shift or festive holiday
 * props). Each overlay carries exact original and overlay states for every edited block and biome
 * column, plus hard exclusion boxes that it must never overlap.
 */
public record WorldOverlaySpec(Meta meta, Window window, Region region, Layers layers) {

  public WorldOverlaySpec {
    Objects.requireNonNull(meta, "meta");
    Objects.requireNonNull(window, "window");
    Objects.requireNonNull(region, "region");
    Objects.requireNonNull(layers, "layers");
    var bounds = region.bounds();
    var exclusions = region.exclusions();
    var paletteSize = layers.blocks().palette().size();
    for (var block : layers.blocks().blocks()) {
      if (block.original() < 0
          || block.original() >= paletteSize
          || block.overlay() < 0
          || block.overlay() >= paletteSize) {
        throw new IllegalArgumentException(
            "overlay " + meta.id() + " block palette index out of bounds at " + block);
      }
      if (!bounds.contains(block.x(), block.y(), block.z())) {
        throw new IllegalArgumentException(
            "overlay " + meta.id() + " block outside bounds: " + block);
      }
      for (var exclusion : exclusions) {
        if (exclusion.box().contains(block.x(), block.y(), block.z())) {
          throw new IllegalArgumentException(
              "overlay "
                  + meta.id()
                  + " block overlaps exclusion "
                  + exclusion.name()
                  + ": "
                  + block);
        }
      }
    }
    var biomePaletteSize = layers.biomes().palette().size();
    for (var column : layers.biomes().biomes()) {
      if (column.original() < 0
          || column.original() >= biomePaletteSize
          || column.overlay() < 0
          || column.overlay() >= biomePaletteSize) {
        throw new IllegalArgumentException(
            "overlay " + meta.id() + " biome palette index out of bounds at " + column);
      }
      if (!bounds.containsHorizontal(column.x(), column.z())) {
        throw new IllegalArgumentException(
            "overlay " + meta.id() + " biome column outside bounds: " + column);
      }
      for (var exclusion : exclusions) {
        if (!exclusion.blocksOnly()
            && exclusion
                .box()
                .intersectsColumn(column.x(), column.z(), column.minY(), column.maxY())) {
          throw new IllegalArgumentException(
              "overlay "
                  + meta.id()
                  + " biome column overlaps exclusion "
                  + exclusion.name()
                  + ": "
                  + column);
        }
      }
    }
  }

  public String id() {
    return meta.id();
  }

  public String world() {
    return meta.world();
  }

  public boolean enabled() {
    return meta.enabled();
  }

  public boolean thawNaturalSnow() {
    return meta.thawNaturalSnow();
  }

  public String firstDay() {
    return window.firstDay();
  }

  public String lastDay() {
    return window.lastDay();
  }

  public Box bounds() {
    return region.bounds();
  }

  public List<NamedBox> exclusions() {
    return region.exclusions();
  }

  public List<String> palette() {
    return layers.blocks().palette();
  }

  public List<BlockDelta> blocks() {
    return layers.blocks().blocks();
  }

  public List<String> biomePalette() {
    return layers.biomes().palette();
  }

  public List<BiomeColumn> biomes() {
    return layers.biomes().biomes();
  }

  public AnnualWindow annualWindow() {
    return AnnualWindow.parse(window.firstDay(), window.lastDay());
  }

  public boolean activeOn(LocalDate day) {
    return annualWindow().contains(day);
  }

  public boolean isExcluded(int x, int y, int z) {
    for (var exclusion : region.exclusions()) {
      if (exclusion.box().contains(x, y, z)) {
        return true;
      }
    }
    return false;
  }

  public record Meta(String id, String world, boolean enabled, boolean thawNaturalSnow) {
    public Meta {
      Objects.requireNonNull(id, "id");
      Objects.requireNonNull(world, "world");
      if (!id.matches("[a-z][a-z0-9_-]{0,47}")) {
        throw new IllegalArgumentException("invalid seasonal overlay id: " + id);
      }
      if (world.isBlank()) {
        throw new IllegalArgumentException("overlay world must not be blank");
      }
    }
  }

  public record Window(String firstDay, String lastDay) {
    public Window {
      Objects.requireNonNull(firstDay, "firstDay");
      Objects.requireNonNull(lastDay, "lastDay");
      AnnualWindow.parse(firstDay, lastDay);
    }
  }

  public record Region(Box bounds, List<NamedBox> exclusions) {
    public Region {
      Objects.requireNonNull(bounds, "bounds");
      exclusions = List.copyOf(exclusions);
    }
  }

  public record BlockLayer(List<String> palette, List<BlockDelta> blocks) {
    public BlockLayer {
      palette = List.copyOf(palette);
      blocks = List.copyOf(blocks);
    }
  }

  public record BiomeLayer(List<String> palette, List<BiomeColumn> biomes) {
    public BiomeLayer {
      palette = List.copyOf(palette);
      biomes = List.copyOf(biomes);
    }
  }

  public record Layers(BlockLayer blocks, BiomeLayer biomes) {
    public Layers {
      Objects.requireNonNull(blocks, "blocks");
      Objects.requireNonNull(biomes, "biomes");
    }
  }

  public record Pos(int x, int y, int z) {}

  public record Box(Pos min, Pos max) {
    public Box {
      Objects.requireNonNull(min, "min");
      Objects.requireNonNull(max, "max");
      if (min.x() > max.x() || min.y() > max.y() || min.z() > max.z()) {
        throw new IllegalArgumentException("invalid box: min > max");
      }
    }

    public int minX() {
      return min.x();
    }

    public int minY() {
      return min.y();
    }

    public int minZ() {
      return min.z();
    }

    public int maxX() {
      return max.x();
    }

    public int maxY() {
      return max.y();
    }

    public int maxZ() {
      return max.z();
    }

    public boolean contains(int x, int y, int z) {
      return x >= min.x()
          && x <= max.x()
          && y >= min.y()
          && y <= max.y()
          && z >= min.z()
          && z <= max.z();
    }

    public boolean containsHorizontal(int x, int z) {
      return x >= min.x() && x <= max.x() && z >= min.z() && z <= max.z();
    }

    public boolean intersectsColumn(int x, int z, int colMinY, int colMaxY) {
      int cellMinX = Math.floorDiv(x, 4) * 4;
      int cellMaxX = cellMinX + 3;
      int cellMinZ = Math.floorDiv(z, 4) * 4;
      int cellMaxZ = cellMinZ + 3;
      int cellMinY = Math.floorDiv(colMinY, 4) * 4;
      int cellMaxY = Math.floorDiv(colMaxY, 4) * 4 + 3;
      return cellMaxX >= min.x()
          && cellMinX <= max.x()
          && cellMaxZ >= min.z()
          && cellMinZ <= max.z()
          && cellMaxY >= min.y()
          && cellMinY <= max.y();
    }
  }

  public record NamedBox(String name, Box box, boolean blocksOnly) {
    public NamedBox {
      if (name == null || name.isBlank()) {
        throw new IllegalArgumentException("exclusion name must not be blank");
      }
      Objects.requireNonNull(box, "box");
    }

    public NamedBox(String name, Box box) {
      this(name, box, false);
    }
  }

  public record BlockDelta(Pos pos, int original, int overlay) {
    public BlockDelta {
      Objects.requireNonNull(pos, "pos");
    }

    public int x() {
      return pos.x();
    }

    public int y() {
      return pos.y();
    }

    public int z() {
      return pos.z();
    }
  }

  public record YRange(int min, int max) {
    public YRange {
      if (min > max) {
        throw new IllegalArgumentException("invalid biome column y range");
      }
    }
  }

  public record PalettePair(int original, int overlay) {}

  public record BiomeColumn(int x, int z, YRange y, PalettePair biomes) {
    public BiomeColumn {
      Objects.requireNonNull(y, "y");
      Objects.requireNonNull(biomes, "biomes");
    }

    public int minY() {
      return y.min();
    }

    public int maxY() {
      return y.max();
    }

    public int original() {
      return biomes.original();
    }

    public int overlay() {
      return biomes.overlay();
    }
  }
}
