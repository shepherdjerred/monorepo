package com.shepherdjerred.thestorm.stats;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Locate the shared ingest fixtures from both the Gradle and IDE test roots. */
final class IngestFixtures {
  private IngestFixtures() {}

  static JsonNode readContract(JsonMapper json) throws IOException {
    return json.readTree(Files.readString(resolveContractPath()));
  }

  static List<String> wireFields(Class<?> type) {
    var names = new ArrayList<String>();
    for (var component : type.getRecordComponents()) {
      if (component.getAccessor().isAnnotationPresent(JsonUnwrapped.class)) {
        names.addAll(wireFields(component.getType()));
      } else {
        names.add(component.getName());
      }
    }
    return names;
  }

  static Path resolveContractPath() {
    var candidates =
        List.of(
            Path.of("../../../../storm-stats/contracts/ingest-v1.json"),
            Path.of("../../../../../storm-stats/contracts/ingest-v1.json"),
            Path.of("packages/storm-stats/contracts/ingest-v1.json"));
    for (var candidate : candidates) {
      if (Files.isRegularFile(candidate)) {
        return candidate.normalize();
      }
    }
    var current = Path.of("").toAbsolutePath();
    while (current != null) {
      var fromPackages = current.resolve("packages/storm-stats/contracts/ingest-v1.json");
      if (Files.isRegularFile(fromPackages)) {
        return fromPackages;
      }
      var sibling = current.resolve("storm-stats/contracts/ingest-v1.json");
      if (Files.isRegularFile(sibling)) {
        return sibling;
      }
      current = current.getParent();
    }
    throw new AssertionError("Could not locate packages/storm-stats/contracts/ingest-v1.json");
  }
}
