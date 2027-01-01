package com.shepherdjerred.thestorm.towns.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalStateException;

import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.region.BlockCorner;
import com.shepherdjerred.thestorm.towns.domain.region.ChunkCorner;
import com.shepherdjerred.thestorm.towns.domain.region.ChunkRange;
import com.shepherdjerred.thestorm.towns.domain.region.Cuboid;
import com.shepherdjerred.thestorm.towns.domain.region.RegionAllowance;
import com.shepherdjerred.thestorm.towns.domain.region.RegionAreas;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import com.shepherdjerred.thestorm.towns.domain.region.RegionSpawns;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class ArenaRegionsTest {
  private static final Cuboid BOX =
      new Cuboid("frontier", new BlockCorner(-20, 70, -16), new BlockCorner(20, 90, 16));
  private static final RegionAreas SINGLE = new RegionAreas(List.of(), List.of(BOX));

  @Test
  void arenaCoordinatesComeFromTheSoleProtectedCuboid() {
    var arenas = regions(SINGLE, RegionProfile.ARENA, List.of());
    var bounds = arenas.require("ring");
    assertThat(bounds.world()).isEqualTo("frontier");
    assertThat(bounds.min().x()).isEqualTo(-20);
    assertThat(bounds.min().y()).isEqualTo(70);
    assertThat(bounds.min().z()).isEqualTo(-16);
    assertThat(bounds.max().x()).isEqualTo(20);
    assertThat(bounds.max().y()).isEqualTo(90);
    assertThat(bounds.max().z()).isEqualTo(16);
    assertThatIllegalStateException().isThrownBy(() -> arenas.require("missing"));
    arenas.bind("ring", (_, _) -> false);
    assertThatIllegalStateException().isThrownBy(() -> arenas.bind("ring", (_, _) -> true));
  }

  @Test
  void bindingRejectsAmbiguousBoundsNonArenaProfilesAndPublicCombat() {
    var chunks = new ChunkRange("frontier", new ChunkCorner(2, 3), new ChunkCorner(4, 5));
    var mixed = new RegionAreas(List.of(chunks), List.of(BOX));
    var multiple = new RegionAreas(List.of(), List.of(BOX, BOX));
    var pvp = new RegionAllowance(Action.ATTACK_PLAYER, Set.of(Subject.ANY));
    for (var arenas :
        List.of(
            regions(mixed, RegionProfile.ARENA, List.of()),
            regions(multiple, RegionProfile.ARENA, List.of()),
            regions(SINGLE, RegionProfile.SAFE, List.of()),
            regions(SINGLE, RegionProfile.PRESERVE, List.of()),
            regions(SINGLE, RegionProfile.ARENA, List.of(pvp)))) {
      assertThatIllegalStateException().isThrownBy(() -> arenas.require("ring"));
      assertThatIllegalStateException().isThrownBy(() -> arenas.bind("ring", (_, _) -> true));
    }
  }

  private static ArenaRegions regions(
      RegionAreas areas, RegionProfile profile, List<RegionAllowance> allow) {
    var region = new AdminRegion("ring", "Ring", areas, allow, RegionSpawns.unlimited(), profile);
    return new ArenaRegions(new RegionIndex(List.of(region)));
  }
}
