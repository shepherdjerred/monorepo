package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

final class SkillsConfigTest {

  private static final String VALID_YAML =
      """
      leaderboardSize: 10
      acrobaticsCooldownSeconds: 60
      multipliers:
        arenaXpMultiplier: 0.25
        wildernessBonus: 0.15
        trackTierBonus: 0.04
        beginnerBonus: 0.25
        mobLevelBonus: 0.15
      xpValues:
        gathering:
          mining:
            commonOre: 15
            rareOre: 30
            ancientDebris: 80
          woodcuttingLog: 12
          excavationBlock: 4
          herbalismHarvest: 8
        combat:
          passiveMob: 8
          hostileMob: 16
          bossMob: 120
          tamingBond: 25
        craft:
          alchemyBrew: 25
          smeltingItem: 6
          salvageItem: 20
          cookingMeal: 8
        adventure:
          fishingCatch: 20
          acrobaticsRoll: 10
          arcanaEnchant: 24
          travel:
            explorationChunk: 12
            seafaringVoyage: 10
            tradingDeal: 15
      """;

  @Test
  void parsesStrictly() {
    var parsed = StrictYaml.parse("skills.yml", VALID_YAML, SkillsConfig.class);
    assertThat(parsed).isEqualTo(Result.ok(SkillsConfig.defaults()));
    assertThat(StrictYaml.parse("skills.yml", VALID_YAML + "unknown: true\n", SkillsConfig.class))
        .isInstanceOf(Result.Err.class);
    assertThat(
            StrictYaml.parse(
                "skills.yml",
                "leaderboardSize: 10\nacrobaticsCooldownSeconds: 60\n",
                SkillsConfig.class))
        .isInstanceOf(Result.Err.class);
  }

  @Test
  void repositorySkillsYamlMatchesSchema() throws Exception {
    var path = Path.of("../../../server/owned/plugins/TheStorm/skills.yml").normalize();
    var yaml = Files.readString(path);
    assertThat(StrictYaml.parse("skills.yml", yaml, SkillsConfig.class))
        .isEqualTo(Result.ok(SkillsConfig.defaults()));
  }

  @Test
  void rejectsOutOfBoundsValues() {
    assertThat(
            StrictYaml.parse(
                "skills.yml",
                VALID_YAML.replace("arenaXpMultiplier: 0.25", "arenaXpMultiplier: -0.1"),
                SkillsConfig.class))
        .isInstanceOf(Result.Err.class);
    assertThat(
            StrictYaml.parse(
                "skills.yml",
                VALID_YAML.replace("commonOre: 15", "commonOre: 0"),
                SkillsConfig.class))
        .isInstanceOf(Result.Err.class);
  }
}
