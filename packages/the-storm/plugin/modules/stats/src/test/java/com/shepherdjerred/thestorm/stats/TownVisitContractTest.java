package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.visit.TownVisit;
import java.io.IOException;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

final class TownVisitContractTest {

  @Test
  void whoAndHowManyCountMatchTheContract() throws IOException {
    var contract = IngestFixtures.readContract(JsonMapper.builder().build());

    assertThat(TownVisit.MIN_VISITORS).isEqualTo(contract.required("minTownVisitors").asInt());
    assertThat(
            contract.required("excludedPlayers").values().stream()
                .map(player -> UUID.fromString(player.asString())))
        .containsExactlyInAnyOrderElementsOf(TownVisit.EXCLUDED_PLAYERS);
  }
}
