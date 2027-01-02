package com.shepherdjerred.thestorm.towns.domain.region;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** The lookup by chunk gives the answers of the plain scan over every area that it replaced. */
final class RegionIndexLookupTest {

  private static final List<String> WORLDS = List.of("world", "skylands");
  private static final int REACH = 400;

  private static Optional<AdminRegion> scanAt(
      List<AdminRegion> regions, String world, BlockCorner at) {
    return regions.stream()
        .filter(region ->
            region.areas().all().stream()
                .anyMatch(area -> area.contains(world, at.x(), at.y(), at.z())))
        .findFirst();
  }

  private static Optional<AdminRegion> scanOverlapping(List<AdminRegion> regions, ChunkPos chunk) {
    return regions.stream()
        .filter(region ->
            region.areas().all().stream()
                .anyMatch(
                    area -> area.world().equals(chunk.world()) && area.footprintContains(chunk)))
        .findFirst();
  }

  private static AdminRegion region(SplittableRandom random, int number) {
    var chunks = new ArrayList<ChunkRange>();
    var cuboids = new ArrayList<Cuboid>();
    for (var i = random.nextInt(1, 6); i > 0; i--) {
      var world = WORLDS.get(random.nextInt(WORLDS.size()));
      // One area in twenty spans the whole test world, past the limit for listing by chunk.
      var span = random.nextInt(20) == 0 ? 2 * REACH : 60;
      var x = random.nextInt(-REACH, REACH);
      var z = random.nextInt(-REACH, REACH);
      if (random.nextInt(4) == 0) {
        var corner = new ChunkCorner(x >> 4, z >> 4);
        chunks.add(
            new ChunkRange(
                world,
                corner,
                new ChunkCorner(
                    corner.x() + random.nextInt(span / 8), corner.z() + random.nextInt(span / 8))));
      } else {
        var y = random.nextInt(-64, 300);
        cuboids.add(
            new Cuboid(
                world,
                new BlockCorner(x, y, z),
                new BlockCorner(
                    x + random.nextInt(span), y + random.nextInt(80), z + random.nextInt(span))));
      }
    }
    return new AdminRegion(
        "region-" + number,
        "Region " + number,
        new RegionAreas(chunks, cuboids),
        List.of(),
        RegionSpawns.unlimited(),
        RegionProfile.PRESERVE);
  }

  @ParameterizedTest
  @ValueSource(longs = {1, 2, 3, 4, 5, 6})
  void everyBlockAndChunkResolvesAsTheScanDid(long seed) {
    var random = new SplittableRandom(seed);
    var regions = new ArrayList<AdminRegion>();
    for (var i = 0; i < 60; i++) {
      regions.add(region(random, i));
    }
    var index = new RegionIndex(regions);
    var winners = new HashSet<String>();

    for (var i = 0; i < 20_000; i++) {
      var world = WORLDS.get(random.nextInt(WORLDS.size()));
      var at =
          new BlockCorner(
              random.nextInt(-REACH - 50, REACH + 50),
              random.nextInt(-64, 320),
              random.nextInt(-REACH - 50, REACH + 50));
      var expected = scanAt(regions, world, at);
      assertThat(index.at(world, at.x(), at.y(), at.z()))
          .as("%s %s", world, at)
          .isEqualTo(expected);
      expected.ifPresent(region -> winners.add(region.id()));
    }
    assertThat(winners).as("the blocks tried reach many regions").hasSizeGreaterThan(20);
    for (var world : WORLDS) {
      for (var chunk : new ChunkPos(world, 0, 0).square(40)) {
        assertThat(index.overlapping(chunk))
            .as("%s", chunk)
            .isEqualTo(scanOverlapping(regions, chunk));
      }
    }
  }

  /** Corners are where an off-by-one would hide, so try each one and the block beyond it. */
  @ParameterizedTest
  @ValueSource(longs = {7, 8, 9})
  void everyCornerResolvesAsTheScanDid(long seed) {
    var random = new SplittableRandom(seed);
    var regions = new ArrayList<AdminRegion>();
    for (var i = 0; i < 80; i++) {
      regions.add(region(random, i));
    }
    var index = new RegionIndex(regions);
    regions.stream()
        .flatMap(region -> region.areas().cuboids().stream())
        .forEach(box -> checkCorners(index, regions, box));
  }

  private static void checkCorners(RegionIndex index, List<AdminRegion> regions, Cuboid box) {
    var from = box.from();
    var to = box.to();
    for (var x : List.of(from.x() - 1, from.x(), to.x(), to.x() + 1)) {
      for (var z : List.of(from.z() - 1, from.z(), to.z(), to.z() + 1)) {
        for (var y : List.of(from.y() - 1, from.y(), to.y(), to.y() + 1)) {
          assertThat(index.at(box.world(), x, y, z))
              .isEqualTo(scanAt(regions, box.world(), new BlockCorner(x, y, z)));
        }
      }
    }
  }

  @Test
  void aWideRegionListedFirstWinsOverASmallOneAndOneListedLastGivesWay() {
    var wide = new ChunkRange("world", new ChunkCorner(-500, -500), new ChunkCorner(500, 500));
    assertThat(wide.footprintSize()).isGreaterThan(RegionChunks.WIDE);
    var everywhere = named("everywhere", new RegionAreas(List.of(wide), List.of()));
    var shop =
        named(
            "shop",
            new RegionAreas(
                List.of(),
                List.of(
                    new Cuboid("world", new BlockCorner(0, 60, 0), new BlockCorner(4, 70, 4)))));

    var wideFirst = new RegionIndex(List.of(everywhere, shop));
    assertThat(wideFirst.at("world", 2, 65, 2)).contains(everywhere);
    assertThat(wideFirst.overlapping(new ChunkPos("world", 0, 0))).contains(everywhere);
    var shopFirst = new RegionIndex(List.of(shop, everywhere));
    assertThat(shopFirst.at("world", 2, 65, 2)).contains(shop);
    assertThat(shopFirst.at("world", 2, 71, 2)).contains(everywhere);
    assertThat(shopFirst.overlapping(new ChunkPos("world", 0, 0))).contains(shop);
    assertThat(shopFirst.overlapping(new ChunkPos("world", 1, 0))).contains(everywhere);
    assertThat(shopFirst.overlapping(new ChunkPos("nowhere", 0, 0))).isEmpty();
  }

  private static AdminRegion named(String id, RegionAreas areas) {
    return new AdminRegion(
        id, id, areas, List.of(), RegionSpawns.unlimited(), RegionProfile.PRESERVE);
  }
}
