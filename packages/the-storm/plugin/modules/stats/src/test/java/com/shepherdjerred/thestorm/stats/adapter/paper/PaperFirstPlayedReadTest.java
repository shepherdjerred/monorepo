package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import org.junit.jupiter.api.Test;

class PaperFirstPlayedReadTest {

  @Test
  void zeroMeansThePlayerHasNoFirstJoinTime() {
    assertThat(PaperFirstPlayedRead.toInstant(0L)).isEmpty();
  }

  @Test
  void positiveMillisAreTheFirstJoinInstant() {
    assertThat(PaperFirstPlayedRead.toInstant(1_759_305_600_000L))
        .contains(Instant.parse("2025-10-01T08:00:00Z"));
  }
}
