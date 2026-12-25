package com.shepherdjerred.thestorm.safety.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class EvidenceBeforeTest {
  @Test
  void aDateMeansMidnightUtc() {
    assertThat(EvidenceBefore.parse("2026-11-25"))
        .contains(new EvidenceBefore(Instant.parse("2026-11-25T00:00:00Z"), 0));
  }

  @Test
  void anOptionReadsBackAsTheSamePlace() {
    var place = new EvidenceBefore(Instant.parse("2026-11-25T14:30:00.123456789Z"), 42);
    assertThat(place.option()).isEqualTo("before:2026-11-25T14:30:00.123456789Z#42");
    assertThat(EvidenceBefore.parse(place.option().substring(EvidenceBefore.PREFIX.length())))
        .contains(place);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "",
        "yesterday",
        "2026-13-01",
        "2026-02-30",
        "25-11-2026",
        "2026-11-25T14:30:00",
        "2026-11-25T99:00:00Z",
        "2026-11-25#-1",
        "+99999-01-01"
      })
  void anythingElseIsRefused(String value) {
    assertThat(EvidenceBefore.parse(value)).isEmpty();
  }
}
