package com.shepherdjerred.thestorm.returning.adapter.files;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.returning.domain.LegacyProfile;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class BundledRosterTest {

  @Test
  void theShippedRosterParsesAndKnowsXiguaJerredsOriginalAccount() {
    var roster = BundledRoster.load();

    assertThat(roster.size()).isGreaterThan(6_000);
    var xigua = UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0");
    assertThat(roster.profile(xigua))
        .contains(
            new LegacyProfile(
                xigua, "RiotShielder", "main-map1-2015-07-09", Optional.of("RiotShielder")));
  }
}
