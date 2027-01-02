package com.shepherdjerred.thestorm.skylands.domain.isles;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;

final class LifeTest {
  private static final Isles ISLES = IslesResources.read(1731);

  private static Stream<Structure> structures(Kind kind) {
    return ISLES.plan().built().structures().stream().filter(s -> s.site().kind() == kind);
  }

  static List<Spot> villagers() {
    return structures(Kind.VILLAGE).limit(3).flatMap(s -> s.people().stream()).toList();
  }

  @ParameterizedTest
  @MethodSource("villagers")
  void villagersStandOnSomethingAndHaveHeadroom(Spot at) {
    var cx = at.x() >> 4;
    var cz = at.z() >> 4;
    var chunk = ISLES.chunk(cx, cz);

    assertThat(ISLES.life().people(cx, cz)).contains(at);
    assertThat(chunk.get(at.x(), at.y() - 1, at.z())).isNotNull();
    assertThat(chunk.open(at.x(), at.y() + 1, at.z())).isTrue();
  }

  @ParameterizedTest
  @EnumSource(
      value = Kind.class,
      names = {"HANGING_COTTAGE", "OVERGROWN_GREENHOUSE"})
  void somebodyLivesInTheLowestHomesToo(Kind kind) {
    assertThat(structures(kind)).allSatisfy(s -> assertThat(s.people()).isNotEmpty());
  }

  @Test
  void noGuardianedLandmarkSharesTheLandOfTheSecondVillageInTheRuins() {
    var village = structures(Kind.VILLAGE).map(Structure::site).reduce((a, b) -> b).orElseThrow();

    assertThat(village.host().family).isEqualTo(Family.RUINS);
    assertThat(ISLES.plan().built().structures())
        .extracting(Structure::site)
        .filteredOn(s -> s.kind().landmark())
        .noneMatch(s -> s.host().equals(village.host()));
  }

  @Test
  void everyGiantHiveLetsItsBeesOutOnce() {
    structures(Kind.GIANT_BEEHIVE)
        .forEach(s -> {
          var x = s.site().x() + Turn.dx(s.site().turn()) * 11;
          var z = s.site().z() + Turn.dz(s.site().turn()) * 11;
          assertThat(ISLES.life().hives(x >> 4, z >> 4)).hasSize(1);
        });
  }

  @Test
  void fishAreInWater() {
    var seen = 0;
    for (var k = 0; k < 1600; k++) {
      var cx = k % 40 - 20;
      var cz = k / 40 - 20;
      var shoal = ISLES.life().shoal(cx, cz);
      if (shoal == null) continue;
      var at = shoal.at();
      if (ISLES.chunk(cx, cz).get(at.x(), at.y(), at.z()) == Rock.WATER) seen++;
    }
    assertThat(seen).isPositive();
  }

  @Test
  void visitorsArriveOnFirmGroundBeforeASkyport() {
    var arrival = ISLES.arrival();
    var at = arrival.at();
    var chunk = ISLES.chunk(at.x() >> 4, at.z() >> 4);

    assertThat(chunk.get(at.x(), at.y() - 1, at.z())).isNotNull();
    assertThat(chunk.open(at.x(), at.y(), at.z())).isTrue();
    assertThat(chunk.open(at.x(), at.y() + 1, at.z())).isTrue();
    assertThat(structures(Kind.SKYPORT))
        .anyMatch(s ->
            s.site().turn() * 90 == arrival.yaw()
                && Math.hypot(s.site().x() - at.x(), s.site().z() - at.z()) < 40);
  }
}
