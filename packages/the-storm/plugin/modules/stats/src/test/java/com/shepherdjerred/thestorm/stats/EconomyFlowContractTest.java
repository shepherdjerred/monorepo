package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.economy.domain.FlowReason;
import com.shepherdjerred.thestorm.stats.adapter.paper.StatsSampler;
import java.io.IOException;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

final class EconomyFlowContractTest {

  @Test
  void aFullWindowOfEveryReasonFitsTheLimit() throws IOException {
    var contract = IngestFixtures.readContract(JsonMapper.builder().build());
    var reasons =
        contract.required("economyFlowReasons").values().stream().map(JsonNode::asString).toList();

    assertThat(FlowReason.labels()).containsExactlyElementsOf(reasons);
    assertThat(reasons.size() * StatsSampler.ECONOMY_FLOW_WINDOW_DAYS)
        .isLessThanOrEqualTo(contract.required("maxEconomyFlows").asInt());
  }
}
