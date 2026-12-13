package com.shepherdjerred.thestorm.seasonal.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.seasonal.domain.FountainLayout;
import com.shepherdjerred.thestorm.seasonal.domain.FountainLayout.Point;
import com.shepherdjerred.thestorm.seasonal.domain.FountainProtocol;
import com.shepherdjerred.thestorm.seasonal.domain.FountainProtocol.State;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

final class FountainContentTest {

  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm");

  @Test
  void shipsTheReviewedWorldAndFountainWaterStatesWithBothSnapshots() {
    var layout =
        ConfigFiles.load(SHIPPED.resolve("winter-vigil-fountain.json"), FountainLayout.class);
    assertThat(layout.world()).isEqualTo("world");
    assertThat(layout.first()).isEqualTo(new Point(-6, 62, -6));
    assertThat(layout.last()).isEqualTo(new Point(6, 77, 6));
    assertThat(layout.fountain()).hasSize(2704);
    assertThat(layout.lantern()).hasSize(2704);
    assertThat(layout.fountain().stream().map(layout.palette()::get))
        .filteredOn(block -> block.startsWith("minecraft:water["))
        .hasSize(155);
  }

  @Test
  void shippedReceiptUsesTheSharedProtocol() {
    var protocol =
        ConfigFiles.load(SHIPPED.resolve("fountain-reconcile.json"), FountainProtocol.class);
    assertThat(protocol.receipt(State.RESTORED)).isEqualTo("SEASONAL_FOUNTAIN RESTORED");
  }
}
