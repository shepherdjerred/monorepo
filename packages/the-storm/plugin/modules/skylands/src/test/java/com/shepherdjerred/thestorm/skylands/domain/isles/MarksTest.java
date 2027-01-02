package com.shepherdjerred.thestorm.skylands.domain.isles;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import java.util.HashSet;
import java.util.List;
import org.junit.jupiter.api.Test;

final class MarksTest {
  private static final String PLAN = IslesResources.text(IslesResources.PLAN);
  private static final String PIECES = IslesResources.text(IslesResources.PIECES);

  @Test
  void everyContainerIsMarkedWhereItStands() {
    var isles = Isles.read(1731, PLAN, PIECES);
    var spires = isles.marks().stream().filter(m -> m.site().kind() == Kind.STORM_SPIRE).toList();

    assertThat(spires.stream().filter(m -> m.name().equals("vault")))
        .hasSize(Kind.STORM_SPIRE.count().wanted());
    var built = spires.stream().filter(m -> SkylandsSpots.CONTAINERS.contains(m.name())).toList();
    for (var mark : built) {
      var at = mark.at();
      var block = isles.chunk(at.x() >> 4, at.z() >> 4).get(at.x(), at.y(), at.z());
      assertThat(block == null ? "air" : block.name()).isEqualTo(mark.name());
    }
  }

  @Test
  void aNamedSpotTurnsWithItsPiece() {
    var from = PIECES.indexOf("piece storm-spire/base-1\n");
    var at = PIECES.indexOf("\nspots ", from);
    var end = PIECES.indexOf("\npalette ", at);
    var marked = PIECES.substring(0, at) + "\nspots 1\nturned 3 0 5" + PIECES.substring(end);

    var isles = Isles.read(1731, PLAN, marked);

    var turns = new HashSet<Integer>();
    for (var structure : isles.plan().built().structures()) {
      var site = structure.site();
      if (site.kind() != Kind.STORM_SPIRE) continue;
      for (var mark : structure.marks(new Mark.Who(site.kind(), 1))) {
        if (!mark.name().equals("turned")) continue;
        turns.add(site.turn());
        assertThat(mark.part()).isZero();
        assertThat(List.of(mark.at().x() - site.x(), mark.at().z() - site.z()))
            .isEqualTo(List.of(Turn.x(3, 5, site.turn()), Turn.z(3, 5, site.turn())));
      }
    }
    assertThat(turns).isNotEmpty();
  }
}
