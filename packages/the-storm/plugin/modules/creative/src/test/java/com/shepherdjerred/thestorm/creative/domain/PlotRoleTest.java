package com.shepherdjerred.thestorm.creative.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

final class PlotRoleTest {

  private static final UUID ACTOR = UUID.fromString("00000000-0000-0000-0000-000000000002");

  @Test
  void aStoredRoleAlwaysWinsAndFriendshipIsNotAsked() {
    var asked = new AtomicInteger();

    for (var role : PlotRole.values()) {
      var found =
          PlotRole.effective(
              Map.of(ACTOR, role),
              ACTOR,
              () -> {
                asked.incrementAndGet();
                return true;
              });
      assertThat(found).contains(role);
    }
    assertThat(asked).hasValue(0);
  }

  @Test
  void withoutAStoredRoleAFriendIsTrustedAndAnyoneElseHasNone() {
    assertThat(PlotRole.effective(Map.of(), ACTOR, () -> true)).contains(PlotRole.TRUSTED);
    assertThat(PlotRole.effective(Map.of(), ACTOR, () -> false)).isEmpty();
  }

  @Test
  void onlyABuildingRoleBuilds() {
    assertThat(PlotRole.builds(Optional.of(PlotRole.TRUSTED))).isTrue();
    assertThat(PlotRole.builds(Optional.of(PlotRole.MEMBER))).isTrue();
    assertThat(PlotRole.builds(Optional.of(PlotRole.DENIED))).isFalse();
    assertThat(PlotRole.builds(Optional.empty())).isFalse();
  }
}
