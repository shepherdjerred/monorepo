package com.shepherdjerred.thestorm.snd.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class SndDiscoveryTest {
  @Test
  void describesAnEmptyLiveMatchAsInProgress() {
    var match =
        new MatchSnapshot(
            UUID.randomUUID(),
            MatchSnapshot.PhaseKind.LIVE,
            Instant.EPOCH,
            Optional.empty(),
            List.of(),
            List.of(),
            List.of(),
            Optional.empty(),
            Optional.empty(),
            Optional.empty(),
            Optional.empty());
    assertThat(SndDiscovery.game(match, false).status())
        .isEqualTo("Match in progress · join the next match · 0 players");
    assertThat(SndDiscovery.game(match, true).status()).isEqualTo("Match in progress · 0 players");
  }
}
