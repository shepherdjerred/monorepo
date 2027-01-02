package com.shepherdjerred.thestorm.skylands.domain.isles;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import java.util.Arrays;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class PlanReaderTest {
  private static final String PLAN = IslesResources.text(IslesResources.PLAN);
  private static final String PIECES = IslesResources.text(IslesResources.PIECES);

  @Test
  void theShippedPlanHoldsTheWholeWorld() {
    var plan = Isles.read(1731, PLAN, PIECES).plan();

    assertThat(plan.lands().large()).hasSize(166);
    assertThat(plan.lands().islands()).hasSizeGreaterThan(5_000);
    assertThat(plan.road().slabs()).isNotEmpty();
    // The ruins have one village more than the draw gives them.
    assertThat(plan.built().villages()).hasSize(Kind.VILLAGE.count().wanted() + 1);
    var kinds =
        plan.built().structures().stream()
            .map(s -> s.site().kind())
            .collect(Collectors.groupingBy(Function.identity(), Collectors.counting()));
    assertThat(kinds).containsOnlyKeys(Arrays.asList(Kind.values()));
  }

  @Test
  void aPlanForAnotherSeedIsRefused() {
    assertThatThrownBy(() -> Isles.read(1732, PLAN, PIECES)).hasMessageContaining("seed 1731");
  }

  @ParameterizedTest
  @CsvSource({
    "isles-plan 1, isles-plan 2",
    "seed 1731, sead 1731",
    "lands 166, lands 165",
    "stamps 2, stamps 1",
    "storm-spire/base-1, storm-spire/base-9",
    "skyport/main-1 14 143 118 0, skyport/main-1 14 143 118 4",
    "14 143 118 0 143, 14 143 118 -1 143",
    "-\\*252 1\\*2, -*252 -5*2"
  })
  void anyMismatchIsRefused(String good, String bad) {
    var broken = PLAN.replaceFirst(good, bad);

    assertThat(broken).isNotEqualTo(PLAN);
    assertThatThrownBy(() -> Isles.read(1731, broken, PIECES))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void aTruncatedOrExtendedTextIsRefused() {
    var half = PLAN.substring(0, PLAN.length() / 2);

    assertThatThrownBy(() -> Isles.read(1731, half, PIECES))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Isles.read(1731, PLAN + "more", PIECES))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Isles.read(1731, PLAN, PIECES.substring(0, 5_000)))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
