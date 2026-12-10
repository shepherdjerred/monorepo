package com.shepherdjerred.thestorm.returning.adapter.files;

import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.returning.domain.LegacyRoster;
import java.io.IOException;
import java.io.UncheckedIOException;

/** Reads the generated {@code legacy-players.csv} shipped inside the plugin jar. */
public final class BundledRoster {

  static final String RESOURCE = "/legacy-players.csv";

  private BundledRoster() {}

  /** The bundled roster; a missing or malformed file fails module startup. */
  public static LegacyRoster load() {
    try (var stream =
        requireNonNull(
            BundledRoster.class.getResourceAsStream(RESOURCE), "legacy roster is missing")) {
      return LegacyRoster.parse(new String(stream.readAllBytes(), UTF_8));
    } catch (IOException failure) {
      throw new UncheckedIOException("cannot read the legacy roster", failure);
    }
  }
}
