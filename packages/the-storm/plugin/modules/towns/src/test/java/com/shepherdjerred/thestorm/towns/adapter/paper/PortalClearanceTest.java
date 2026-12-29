package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import java.util.List;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

final class PortalClearanceTest {
  @ParameterizedTest
  @EnumSource(PortalClearance.Status.class)
  void theOutsidePerimeterNeedsEveryChunkLoadedAndFreeOfPortals(PortalClearance.Status status) {
    var claims =
        List.of(Fixtures.claim(Fixtures.TOWN_A, 0, 0), Fixtures.claim(Fixtures.TOWN_A, 1, 0));
    var edge = Fixtures.chunk(2, -1);
    assertThat(
            PortalClearance.inspect(
                claims, c -> c.equals(edge) ? status : PortalClearance.Status.CLEAR))
        .isEqualTo(status);
  }
}
