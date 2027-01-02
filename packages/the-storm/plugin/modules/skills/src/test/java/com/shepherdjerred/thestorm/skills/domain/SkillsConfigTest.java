package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import org.junit.jupiter.api.Test;

final class SkillsConfigTest {

  private static boolean rejects(String yaml) {
    return StrictYaml.parse("skills.yml", yaml, SkillsConfig.class) instanceof Result.Err;
  }

  private static String changed(String from, String to) {
    var yaml = ShippedSkills.yaml();
    assertThat(yaml).contains(from);
    return yaml.replace(from, to);
  }

  @Test
  void parsesStrictly() {
    assertThat(ShippedSkills.config().leaderboardSize()).isEqualTo(10);
    assertThat(rejects(ShippedSkills.yaml() + "unknown: true\n")).isTrue();
    assertThat(rejects("leaderboardSize: 10\nacrobaticsCooldownSeconds: 60\n")).isTrue();
  }

  @Test
  void rejectsOutOfBoundsValues() {
    assertThat(rejects(changed("arenaXpMultiplier: 0.25", "arenaXpMultiplier: -0.1"))).isTrue();
    assertThat(rejects(changed("commonOre: 15", "commonOre: 0"))).isTrue();
    assertThat(rejects(changed("boostedMost: 0.4", "boostedMost: 1.4"))).isTrue();
    assertThat(rejects(changed("weight: 30", "weight: 0"))).isTrue();
  }
}
