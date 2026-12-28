package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.app.ConnectionWire;
import java.io.IOException;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

final class ConnectionIngestContractTest {
  @Test
  void timeoutReportsFlattenSessionAndPerSecondCountsIncludingNulls() throws IOException {
    var mapper = JsonMapper.builder().build();
    var contract = IngestFixtures.readContract(mapper);
    assertThat(ConnectionWire.MAX_SAMPLES)
        .isEqualTo(contract.required("maxConnectionDiagnosticSamples").asInt());
    var sample =
        new ConnectionWire.Sample(
            0,
            new ConnectionWire.Keepalives(1, 0, null, 500L),
            new ConnectionWire.Traffic(3, 9040L, 128L));
    var id = "11111111-2222-4333-8444-555555555555";
    var session = new ConnectionWire.Session(id, id, "Alice");
    var event =
        new ConnectionWire.Event(
            ConnectionWire.TYPE,
            id,
            "2026-11-22T19:00:00Z",
            new ConnectionWire.Report(session, "timeout", List.of(sample)));
    var tree = mapper.readTree(mapper.writeValueAsString(event));
    var eventFields = contract.required("eventFields").required(ConnectionWire.TYPE);
    assertFields(eventFields, tree, ConnectionWire.Event.class);
    assertFields(
        contract.required("connectionDiagnosticSampleFields"),
        tree.required("samples").required(0),
        ConnectionWire.Sample.class);
  }

  private static void assertFields(JsonNode fields, JsonNode tree, Class<?> type) {
    var expected = fields.valueStream().map(JsonNode::asString).toList();
    assertThat(IngestFixtures.wireFields(type)).containsExactlyElementsOf(expected);
    assertThat(tree.propertyNames()).containsExactlyInAnyOrderElementsOf(expected);
  }
}
