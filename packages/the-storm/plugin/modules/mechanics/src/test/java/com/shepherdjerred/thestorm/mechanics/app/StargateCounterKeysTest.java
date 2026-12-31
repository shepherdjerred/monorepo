package com.shepherdjerred.thestorm.mechanics.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.counters.GameCounters;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class StargateCounterKeysTest {

  private static final UUID FIRST = new UUID(1, 2);
  private static final UUID SECOND = new UUID(3, 4);

  @Test
  void aGateKeyNeverChangesAndDoesNotCarryItsId() {
    // Stored forever: a change here would split a gate's history.
    assertThat(StargateCounterKeys.gate(FIRST)).isEqualTo("g399ba5870b3e");
    assertThat(StargateCounterKeys.gate(SECOND)).isNotEqualTo(StargateCounterKeys.gate(FIRST));
  }

  @Test
  void tripsAreDirectedAndValidSubkeys() {
    var there = StargateCounterKeys.trip(FIRST, SECOND);
    assertThat(there).isNotEqualTo(StargateCounterKeys.trip(SECOND, FIRST));
    for (var subkey : new String[] {there, StargateCounterKeys.worldTrip(FIRST, "map2")}) {
      assertThat(subkey).matches(GameCounters.SUBKEY);
      assertThat(subkey.length()).isLessThanOrEqualTo(GameCounters.MAX_SUBKEY_LENGTH);
    }
  }
}
