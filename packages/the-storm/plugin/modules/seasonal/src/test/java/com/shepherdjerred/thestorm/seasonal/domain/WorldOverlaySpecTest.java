package com.shepherdjerred.thestorm.seasonal.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.seasonal.config.WorldOverlayFiles;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.List;
import org.junit.jupiter.api.Test;

final class WorldOverlaySpecTest {

  private static final Path OVERLAYS_DIR =
      Path.of("../../../server/owned/plugins/TheStorm/overlays");
  private static final Path FOUNTAIN_FILE =
      Path.of("../../../server/owned/plugins/TheStorm/winter-vigil-fountain.json");

  private static final WorldOverlaySpec.Box BOUNDS =
      new WorldOverlaySpec.Box(
          new WorldOverlaySpec.Pos(-100, 50, -210), new WorldOverlaySpec.Pos(150, 120, 100));
  private static final WorldOverlaySpec.NamedBox FOUNTAIN =
      new WorldOverlaySpec.NamedBox(
          "winter-vigil-fountain",
          new WorldOverlaySpec.Box(
              new WorldOverlaySpec.Pos(-6, 62, -6), new WorldOverlaySpec.Pos(6, 77, 6)));

  @Test
  void shippedWinterOverlaysLoadCleanlyAreDisjointAndRespectFountainAndParcels() {
    var overlays = WorldOverlayFiles.loadDirectory(OVERLAYS_DIR);
    assertThat(overlays)
        .extracting(WorldOverlaySpec::id)
        .containsExactlyInAnyOrder("spawn-winter-festive", "spawn-winter-snow");

    var snow =
        overlays.stream().filter(o -> o.id().equals("spawn-winter-snow")).findFirst().orElseThrow();
    var festive =
        overlays.stream()
            .filter(o -> o.id().equals("spawn-winter-festive"))
            .findFirst()
            .orElseThrow();

    assertThat(snow.enabled()).isTrue();
    assertThat(snow.firstDay()).isEqualTo("12-21");
    assertThat(snow.lastDay()).isEqualTo("01-24");
    assertThat(snow.thawNaturalSnow()).isTrue();
    assertThat(snow.blocks()).isNotEmpty();
    assertThat(snow.biomes()).isNotEmpty();

    // Weather reaches each court, but the event leaves the floor and headroom alone.
    assertWinterCourt(snow, new WorldOverlaySpec.Pos(-3, 66, 182), 8, 7);
    assertWinterCourt(snow, new WorldOverlaySpec.Pos(87, 77, 182), 15, 11);
    assertWinterCourt(snow, new WorldOverlaySpec.Pos(40, 71, 246), 22, 17);

    assertThat(festive.enabled()).isTrue();
    assertThat(festive.firstDay()).isEqualTo("12-21");
    assertThat(festive.lastDay()).isEqualTo("01-04");
    assertThat(festive.thawNaturalSnow()).isFalse();
    assertThat(festive.blocks()).isNotEmpty();

    // Verify strictly disjoint block positions between snow and festive overlays.
    var snowPositions = new HashSet<String>();
    for (var b : snow.blocks()) {
      snowPositions.add(b.x() + "," + b.y() + "," + b.z());
    }
    for (var b : festive.blocks()) {
      assertThat(snowPositions).doesNotContain(b.x() + "," + b.y() + "," + b.z());
    }

    // Verify neither overlay touches the Winter Vigil fountain blocks; snow biomes cover the
    // fountain so it snows instead of rains, while still excluding windmill-altar biomes.
    var fountain = ConfigFiles.load(FOUNTAIN_FILE, FountainLayout.class);
    var fountainBox =
        new WorldOverlaySpec.Box(
            new WorldOverlaySpec.Pos(
                fountain.first().x(), fountain.first().y(), fountain.first().z()),
            new WorldOverlaySpec.Pos(
                fountain.last().x(), fountain.last().y(), fountain.last().z()));
    var windmillBox =
        snow.exclusions().stream()
            .filter(e -> e.name().equals("windmill-altar"))
            .findFirst()
            .orElseThrow()
            .box();
    for (var overlay : overlays) {
      assertThat(overlay.blocks()).noneMatch(b -> fountainBox.contains(b.x(), b.y(), b.z()));
      assertThat(overlay.exclusions())
          .extracting(WorldOverlaySpec.NamedBox::name)
          .contains(
              "winter-vigil-fountain",
              "parcel:shop-avenue-01",
              "parcel:shop-avenue-18",
              "treasury",
              "windmill-altar");
    }
    assertThat(snow.biomes())
        .anyMatch(c -> fountainBox.intersectsColumn(c.x(), c.z(), c.minY(), c.maxY()));
    assertThat(snow.biomes())
        .noneMatch(c -> windmillBox.intersectsColumn(c.x(), c.z(), c.minY(), c.maxY()));
  }

  private static void assertWinterCourt(
      WorldOverlaySpec snow, WorldOverlaySpec.Pos center, int width, int depth) {
    int x = center.x();
    int y = center.y();
    int z = center.z();
    assertThat(snow.biomes())
        .anyMatch(c ->
            (c.x() >> 2) == (x >> 2)
                && (c.z() >> 2) == (z >> 2)
                && c.minY() <= y
                && c.maxY() >= y + 2);
    assertThat(snow.blocks())
        .noneMatch(b ->
            Math.abs(b.x() - x) <= width
                && Math.abs(b.z() - z) <= depth
                && b.y() >= y
                && b.y() <= y + 2);
  }

  @Test
  void acceptsValidDisjointBlocksAndBiomesAndEvaluatesCrossYearWindow() {
    var spec =
        new WorldOverlaySpec(
            new WorldOverlaySpec.Meta("spawn-winter-snow", "world", true, true),
            new WorldOverlaySpec.Window("12-21", "01-24"),
            new WorldOverlaySpec.Region(BOUNDS, List.of(FOUNTAIN)),
            new WorldOverlaySpec.Layers(
                new WorldOverlaySpec.BlockLayer(
                    List.of("minecraft:air", "minecraft:snow[layers=1]"),
                    List.of(
                        new WorldOverlaySpec.BlockDelta(
                            new WorldOverlaySpec.Pos(10, 65, 10), 0, 1))),
                new WorldOverlaySpec.BiomeLayer(
                    List.of("minecraft:plains", "minecraft:snowy_taiga"),
                    List.of(
                        new WorldOverlaySpec.BiomeColumn(
                            12,
                            12,
                            new WorldOverlaySpec.YRange(60, 100),
                            new WorldOverlaySpec.PalettePair(0, 1))))));

    assertThat(spec.activeOn(LocalDate.of(2026, 12, 20))).isFalse();
    assertThat(spec.activeOn(LocalDate.of(2026, 12, 21))).isTrue();
    assertThat(spec.activeOn(LocalDate.of(2027, 1, 24))).isTrue();
    assertThat(spec.activeOn(LocalDate.of(2027, 1, 25))).isFalse();
  }

  @Test
  void rejectsBlockOrBiomeCellOverlappingExclusionPrism() {
    var meta = new WorldOverlaySpec.Meta("spawn-winter-snow", "world", true, true);
    var window = new WorldOverlaySpec.Window("12-21", "01-24");
    var region = new WorldOverlaySpec.Region(BOUNDS, List.of(FOUNTAIN));

    assertThatThrownBy(() ->
            new WorldOverlaySpec(
                meta,
                window,
                region,
                new WorldOverlaySpec.Layers(
                    new WorldOverlaySpec.BlockLayer(
                        List.of("minecraft:air", "minecraft:snow[layers=1]"),
                        List.of(
                            new WorldOverlaySpec.BlockDelta(
                                new WorldOverlaySpec.Pos(0, 65, 0), 0, 1))),
                    new WorldOverlaySpec.BiomeLayer(List.of(), List.of()))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("winter-vigil-fountain");

    assertThatThrownBy(() ->
            new WorldOverlaySpec(
                meta,
                window,
                region,
                new WorldOverlaySpec.Layers(
                    new WorldOverlaySpec.BlockLayer(List.of(), List.of()),
                    new WorldOverlaySpec.BiomeLayer(
                        List.of("minecraft:plains", "minecraft:snowy_taiga"),
                        List.of(
                            new WorldOverlaySpec.BiomeColumn(
                                0,
                                0,
                                new WorldOverlaySpec.YRange(60, 80),
                                new WorldOverlaySpec.PalettePair(0, 1)))))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("winter-vigil-fountain");

    // 4x4x4 biome cell containing (-5, -8) spans x=-8..-5, z=-8..-5 and overlaps fountain x=-6..6,
    // z=-6..6.
    assertThatThrownBy(() ->
            new WorldOverlaySpec(
                meta,
                window,
                region,
                new WorldOverlaySpec.Layers(
                    new WorldOverlaySpec.BlockLayer(List.of(), List.of()),
                    new WorldOverlaySpec.BiomeLayer(
                        List.of("minecraft:plains", "minecraft:snowy_taiga"),
                        List.of(
                            new WorldOverlaySpec.BiomeColumn(
                                -5,
                                -8,
                                new WorldOverlaySpec.YRange(60, 80),
                                new WorldOverlaySpec.PalettePair(0, 1)))))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("winter-vigil-fountain");
  }
}
