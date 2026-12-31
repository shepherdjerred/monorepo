package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.stats.app.GameCounterWire;
import java.io.IOException;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Verifies that anonymous gameplay totals match the shared ingest contract. */
final class GameCounterContractTest {
  private static final JsonMapper JSON = JsonMapper.builder().build();

  @Test
  void recordsLimitsAndPatternsMatchTheContract() throws IOException {
    var contract = IngestFixtures.readContract(JSON);
    assertFields(
        contract.required("eventFields").required(GameCounterWire.TYPE),
        GameCounterWire.Event.class);
    assertFields(contract.required("gameCounterFields"), GameCounterWire.Row.class);
    assertFields(contract.required("gameCounterTrackedFields"), GameCounterWire.Tracked.class);
    assertThat(GameCounterWire.MAX_ROWS).isEqualTo(contract.required("maxGameCounterRows").asInt());
    assertThat(GameCounters.MAX_SUBKEY_LENGTH)
        .isEqualTo(contract.required("maxGameCounterSubkeyLength").asInt());
    assertThat(GameCounters.SUBKEY.pattern())
        .isEqualTo(contract.required("gameCounterSubkeyPattern").asString());
    var key = contract.required("gameCounterKeyPattern").asString();
    assertThat(GameCounter.values())
        .hasSizeLessThanOrEqualTo(contract.required("maxGameCounters").asInt())
        .allSatisfy(counter -> assertThat(counter.key()).matches(key));
  }

  private static void assertFields(JsonNode expected, Class<? extends Record> type) {
    assertThat(IngestFixtures.wireFields(type))
        .containsExactlyElementsOf(expected.valueStream().map(JsonNode::asString).toList());
  }
}
