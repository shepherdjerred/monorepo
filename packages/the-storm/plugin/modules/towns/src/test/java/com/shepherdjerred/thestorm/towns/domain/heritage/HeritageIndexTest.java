package com.shepherdjerred.thestorm.towns.domain.heritage;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class HeritageIndexTest {

  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/heritage.yml");

  @Test
  void theFirstCataloguedSiteWinsAnOverlap() {
    var first = site("first", new HeritageSite.Chunk(1, 1), new HeritageSite.Chunk(2, 1));
    var second = site("second", new HeritageSite.Chunk(2, 1), new HeritageSite.Chunk(3, 1));
    var index = new HeritageIndex(List.of(first, second));

    assertThat(index.firstAt(new ChunkPos("world", 1, 1))).contains(first);
    assertThat(index.firstAt(new ChunkPos("world", 2, 1))).contains(first);
    assertThat(index.firstAt(new ChunkPos("world", 3, 1))).contains(second);
    assertThat(index.firstAt(new ChunkPos("world", 4, 1))).isEmpty();
    assertThat(index.firstAt(new ChunkPos("frontier", 1, 1))).isEmpty();
    assertThat(index.chunksIn("world")).hasSize(3).doesNotHaveDuplicates();
    assertThat(index.chunksIn("frontier")).isEmpty();
    assertThat(index.footprintSize(second)).isEqualTo(2);
  }

  /** The index answers exactly what scanning every site's footprint in order would. */
  @Test
  void theShippedCatalogIndexesToItsFootprints() throws Exception {
    var sites = shippedSites();
    var index = new HeritageIndex(sites);
    var expected = new LinkedHashMap<ChunkPos, HeritageSite>();
    for (var site : sites) {
      var footprint = site.footprint();
      assertThat(index.footprintSize(site)).as(site.id()).isEqualTo(footprint.size());
      for (var chunk : footprint) {
        expected.putIfAbsent(chunk, site);
      }
    }

    assertThat(expected).isNotEmpty();
    var worlds = new HashSet<String>();
    for (var entry : expected.entrySet()) {
      worlds.add(entry.getKey().world());
      assertThat(index.firstAt(entry.getKey())).containsSame(entry.getValue());
    }
    var indexed = new HashSet<ChunkPos>();
    for (var world : worlds) {
      assertThat(index.chunksIn(world))
          .doesNotHaveDuplicates()
          .allSatisfy(chunk -> assertThat(chunk.world()).isEqualTo(world));
      indexed.addAll(index.chunksIn(world));
    }
    assertThat(indexed).isEqualTo(expected.keySet());
  }

  private static List<HeritageSite> shippedSites() throws Exception {
    var parsed = StrictYaml.parse("heritage.yml", Files.readString(SHIPPED), HeritageConfig.class);
    return switch (parsed) {
      case Result.Ok(var config) -> config.sites();
      case Result.Err(var problems) -> throw new AssertionError(problems);
    };
  }

  private static HeritageSite site(String id, HeritageSite.Chunk... chunks) {
    return new HeritageSite(
        id,
        id,
        HeritageSite.Kind.HERITAGE,
        "",
        "world",
        RegionProfile.PRESERVE,
        Set.of(chunks),
        List.of(),
        Set.of(),
        List.of(),
        "test");
  }
}
