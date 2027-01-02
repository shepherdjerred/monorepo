package com.shepherdjerred.thestorm.skills.domain;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;

/** The {@code skills.yml} the server ships, so tests run on the real numbers. */
public final class ShippedSkills {
  private ShippedSkills() {}

  public static SkillsConfig config() {
    return StrictYaml.parse("skills.yml", yaml(), SkillsConfig.class)
        .fold(
            config -> config,
            problems -> {
              throw new AssertionError(problems.toString());
            });
  }

  static String yaml() {
    try {
      return Files.readString(Path.of("../../../server/owned/plugins/TheStorm/skills.yml"));
    } catch (IOException failure) {
      throw new UncheckedIOException(failure);
    }
  }
}
