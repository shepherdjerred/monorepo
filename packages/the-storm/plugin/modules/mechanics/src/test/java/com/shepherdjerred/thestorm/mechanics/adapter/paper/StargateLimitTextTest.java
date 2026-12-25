package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateLimits;
import java.util.List;
import org.junit.jupiter.api.Test;

final class StargateLimitTextTest {
  private final StargateLimitText text =
      new StargateLimitText(new StargateLimits(List.of(0, 1, 2, 4, 6)));

  @Test
  void refusalNamesTheCountTheLimitAndTheNextLevel() {
    assertThat(text.refusal(2, 1))
        .isEqualTo(
            "You own 1 of 1 Stargates. Train Mechanic III in /perks to raise the limit to 2, or"
                + " remove one with /stargate remove <network> <gate>.");
    assertThat(text.refusal(5, 9))
        .isEqualTo(
            "You own 9 of 6 Stargates, the highest limit. Remove one with /stargate remove"
                + " <network> <gate> to build another.");
  }

  @Test
  void statusAndLevelRequirementFollowTheLimits() {
    assertThat(text.status(0, 0))
        .isEqualTo("You own 0 of 0 Stargates. Mechanic II raises the limit to 1.");
    assertThat(text.status(5, 3)).isEqualTo("You own 3 of 6 Stargates, the highest limit.");
    assertThat(text.needsLevel()).isEqualTo("You need Mechanic II and access to this network.");
  }
}
