package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.app.SeasonalWire;
import java.io.IOException;
import java.lang.reflect.RecordComponent;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Verifies seasonal wire records match {@code packages/storm-stats/contracts/ingest-v1.json}. */
final class SeasonalIngestContractTest {

  private static final JsonMapper JSON = JsonMapper.builder().build();

  @Test
  void seasonalRecordsAndJsonKeysMatchCanonicalContract() throws IOException {
    var contractPath = resolveContractPath();
    var contract = JSON.readTree(Files.readString(contractPath));

    assertRecordMatches(contract.required("seasonalSnapshotFields"), SeasonalWire.Snapshot.class);
    assertRecordMatches(
        contract.required("seasonalActiveEventFields"), SeasonalWire.ActiveEventSnapshot.class);
    assertRecordMatches(
        contract.required("seasonalUpcomingEventFields"), SeasonalWire.UpcomingEventSnapshot.class);
    assertRecordMatches(
        contract.required("seasonalActivityFields"), SeasonalWire.ActivitySnapshot.class);
    assertRecordMatches(contract.required("seasonalStandingFields"), SeasonalWire.Standing.class);

    var id = UUID.randomUUID().toString();
    var standing = new SeasonalWire.Standing(id, "Alice", 420L);
    var activity =
        new SeasonalWire.ActivitySnapshot(
            "snowball-drive", "Snowball Drive", "goal", 2_500L, 5_000L, 18, List.of(standing));
    var active =
        new SeasonalWire.ActiveEventSnapshot(
            "winterfest",
            "Winterfest",
            "snowfall",
            "snowflakes",
            "2026-12-01",
            "2026-12-31",
            false,
            List.of(activity));
    var upcoming =
        new SeasonalWire.UpcomingEventSnapshot(
            "spring-bloom", "Spring Bloom", "2027-03-20", "2027-04-05");
    var snapshot =
        new SeasonalWire.Snapshot("America/Los_Angeles", List.of(active), List.of(upcoming));

    assertJsonKeysMatch(contract.required("seasonalStandingFields"), standing);
    assertJsonKeysMatch(contract.required("seasonalActivityFields"), activity);
    assertJsonKeysMatch(contract.required("seasonalActiveEventFields"), active);
    assertJsonKeysMatch(contract.required("seasonalUpcomingEventFields"), upcoming);
    assertJsonKeysMatch(contract.required("seasonalSnapshotFields"), snapshot);
  }

  private static void assertRecordMatches(JsonNode expected, Class<? extends Record> type) {
    assertThat(Arrays.stream(type.getRecordComponents()).map(RecordComponent::getName).toList())
        .containsExactlyInAnyOrderElementsOf(stringArray(expected));
  }

  private static void assertJsonKeysMatch(JsonNode expected, Object value) {
    var tree = JSON.readTree(JSON.writeValueAsString(value));
    var keys = new ArrayList<String>();
    tree.propertyNames().forEach(keys::add);
    assertThat(keys).containsExactlyInAnyOrderElementsOf(stringArray(expected));
  }

  private static List<String> stringArray(JsonNode node) {
    var result = new ArrayList<String>();
    for (var element : node) {
      result.add(element.asString());
    }
    return result;
  }

  private static Path resolveContractPath() {
    var dir = Path.of("").toAbsolutePath();
    while (dir != null) {
      var candidate = dir.resolve("packages/storm-stats/contracts/ingest-v1.json");
      if (Files.isRegularFile(candidate)) {
        return candidate;
      }
      dir = dir.getParent();
    }
    throw new IllegalStateException(
        "Could not locate packages/storm-stats/contracts/ingest-v1.json");
  }
}
