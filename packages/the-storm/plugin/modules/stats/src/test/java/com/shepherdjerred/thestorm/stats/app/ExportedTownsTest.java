package com.shepherdjerred.thestorm.stats.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.TownDirectoryEntry;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class ExportedTownsTest {

  private static TownDirectoryEntry town(long id, String name, String kind, int claims) {
    return new TownDirectoryEntry(
        new UUID(1, id), name, kind, 0, Instant.EPOCH, null, 0, claims, null, null, null, 0);
  }

  @Test
  void townsInHistoricalCustodyAreNotListedEvenWhenTheyHoldLand() {
    var riverdale = town(1, "Riverdale", "town", 4);
    var camp = town(2, "Cara", "camp", 1);
    var oldWithLand = town(3, "Old Keep", "heritage", 9);
    var oldWithoutLand = town(4, "Ruins", "heritage", 0);

    assertThat(ExportedTowns.current(List.of(riverdale, camp, oldWithLand, oldWithoutLand)))
        .containsExactly(riverdale, camp);
  }
}
