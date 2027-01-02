package com.shepherdjerred.thestorm.landmarks.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class GuideTest {
  private static final Spot HERE = new Spot(0, 100, 0);
  private static final List<Guide.Goal> ALL =
      List.of(
          new Guide.Goal("storm-spire-1", "Storm Spire", new Spot(300, 0, 0)),
          new Guide.Goal("root-hollow-1", "Root Hollow", new Spot(0, 300, 100)),
          new Guide.Goal("clockwork-observatory-1", "Observatory", HERE));

  @Test
  void theNearestLandmarkThatWasNeverWonIsNext() {
    var here = Set.of("clockwork-observatory-1");
    assertThat(Guide.next(ALL, here, HERE)).map(Guide.Goal::id).contains("root-hollow-1");
    var both = Set.of("clockwork-observatory-1", "root-hollow-1");
    assertThat(Guide.next(ALL, both, HERE)).map(Guide.Goal::id).contains("storm-spire-1");
  }

  @Test
  void nobodyIsSentAnywhereAfterTheLastOne() {
    var all = Set.of("clockwork-observatory-1", "root-hollow-1", "storm-spire-1");
    assertThat(Guide.next(ALL, all, HERE)).isEmpty();
  }
}
