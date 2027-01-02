package com.shepherdjerred.thestorm.skylands.adapter.resource;

import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.zip.GZIPInputStream;

/** Reads the planned world and its buildings off the plugin jar. */
public final class IslesResources {
  /** Where everything stands. The planner writes it: {@code gradle :skylands:planIsles}. */
  public static final String PLAN = "/skylands/isles-plan.txt.gz";

  /** Every building. The structure tool packs it: {@code bun run structures:pack}. */
  public static final String PIECES = "/skylands/isles-pieces.txt.gz";

  private IslesResources() {}

  /** Call once: it parses several megabytes. */
  public static Isles read(long seed) {
    return Isles.read(seed, text(PLAN), text(PIECES));
  }

  public static String text(String resource) {
    try (var input = IslesResources.class.getResourceAsStream(resource)) {
      if (input == null) throw new IllegalStateException("Missing Skylands resource " + resource);
      try (var unpacked = new GZIPInputStream(input)) {
        return new String(unpacked.readAllBytes(), StandardCharsets.UTF_8);
      }
    } catch (IOException failure) {
      throw new UncheckedIOException("Could not read Skylands resource " + resource, failure);
    }
  }
}
