package com.shepherdjerred.thestorm.advancements.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skylands.domain.isles.Kind;
import java.util.Arrays;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class SkylandsMilestonesTest {

  @Test
  void theLandmarksAreTheOnesSkylandsHas() {
    assertThat(SkylandsMilestones.KINDS)
        .containsExactlyInAnyOrderElementsOf(
            Arrays.stream(Kind.values()).filter(Kind::landmark).map(Kind::slug).toList());
  }

  @Test
  void factsAboutOtherThingsEarnNothing() {
    assertThat(SkylandsMilestones.earned(List.of("mechanic:lift", "class:storm-spire-1")))
        .isEmpty();
  }

  @Test
  void twoOfOneKindAreOneLandmarkAndEveryKindIsNeededForAll() {
    assertThat(SkylandsMilestones.earned(facts("storm-spire-1", "storm-spire-2")))
        .containsExactly(SkylandsMilestones.LANDMARK);
    assertThat(
            SkylandsMilestones.earned(
                SkylandsMilestones.KINDS.stream()
                    .map(kind -> SkylandsMilestones.fact(kind + "-1"))
                    .toList()))
        .containsExactly(SkylandsMilestones.LANDMARK, SkylandsMilestones.LANDMARKS);
  }

  @Test
  void placesOfAnyKindAddUp() {
    var villages = IntStream.rangeClosed(1, 50).mapToObj(n -> "village-" + n);
    assertThat(SkylandsMilestones.earned(facts(villages.toArray(String[]::new))))
        .containsExactly("a_survival/skylands/places/10", "a_survival/skylands/places/50");
  }

  private static List<String> facts(String... ids) {
    return Arrays.stream(ids).map(SkylandsMilestones::fact).toList();
  }
}
