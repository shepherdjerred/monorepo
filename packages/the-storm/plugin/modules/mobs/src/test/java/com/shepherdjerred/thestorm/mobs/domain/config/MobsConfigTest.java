package com.shepherdjerred.thestorm.mobs.domain.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.mobs.domain.scaling.Stat;
import com.shepherdjerred.thestorm.mobs.domain.spawn.AdminPolicy;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

final class MobsConfigTest {

  /** The file the server ships, relative to this module's project directory. */
  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/mobs.yml");

  static String shipped() throws IOException {
    return Files.readString(SHIPPED);
  }

  static Result<MobsConfig, List<Problem>> parse(String yaml) {
    return StrictYaml.parse("mobs.yml", yaml, MobsConfig.class);
  }

  static List<Problem> problems(String yaml) {
    return parse(yaml).fold(config -> List.of(), problems -> problems);
  }

  static MobsConfig parsed(String yaml) {
    return parse(yaml)
        .fold(
            config -> config,
            problems -> {
              throw new AssertionError(problems);
            });
  }

  @Test
  void theShippedFileParsesWithTheGentlerLevel100Balance() throws IOException {
    var config = parsed(shipped());

    assertThat(config.beginnerLuck().maxAggro()).isEqualTo(3);
    assertThat(config.beginnerLuck().finalMaxAggro()).isEqualTo(8);
    assertThat(config.levels().cap()).isEqualTo(100);
    assertThat(config.levels().depth().multiplier()).isEqualTo(0.025);
    assertThat(config.levels().depth().period()).isEqualTo(5);
    assertThat(config.levels().depth().transitionY()).isEqualTo(62);
    assertThat(config.levels().world("world")).isPresent();
    assertThat(config.levels().world("world_the_end")).isEmpty();
    assertThat(config.scaling().atCap(Stat.MAX_HEALTH, "zombie")).isEqualTo(0.8);
    assertThat(config.scaling().atCap(Stat.ATTACK_DAMAGE, "zombie")).isEqualTo(0.6);
    assertThat(config.scaling().atCap(Stat.MAX_HEALTH, "enderman")).isZero();
    assertThat(config.exclusions().levelledReasons())
        .containsExactlyInAnyOrder("NATURAL", "JOCKEY", "MOUNT", "PATROL");
    assertThat(config.scaling().atCap(Stat.XP, "zombie")).isEqualTo(1.0);
    assertThat(config.scaling().atCap(Stat.ITEM_DROPS, "zombie")).isEqualTo(0.5);
    assertThat(config.levels().world("world_nether"))
        .hasValueSatisfying(nether -> assertThat(nether.distanceScale()).isEqualTo(4.0));
    for (var world : List.of("world", "frontier", "map2", "skylands")) {
      assertThat(config.levels().world(world))
          .hasValueSatisfying(overworld -> assertThat(overworld.moon()).isTrue());
    }
    assertThat(config.adminRegions().policy()).isEqualTo(AdminPolicy.BLOCK_NATURAL);
    assertThat(config.nameplate().enabled()).isTrue();
    assertThat(config.beginnerLuck().calmFor()).isEqualTo(Duration.ofHours(6));
    assertThat(config.beginnerLuck().normalAfter()).isEqualTo(Duration.ofHours(12));
    assertThat(config.beginnerLuck().initialDamageMultiplier()).isEqualTo(0.1);
    assertThat(config.progression().fullDifficultyAfter()).isEqualTo(Duration.ofHours(150));
    assertThat(config.progression().easeExponent()).isEqualTo(2.0);
    assertThat(config.progression().playerDamageAtFull()).isEqualTo(1.5);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {"easeExponent: 2.0", "fullDifficultyAfter: PT150H", "playerDamageAtFull: 1.5"})
  void everyProgressionKeyIsRequired(String entry) throws IOException {
    var line = "  " + entry + "\n";
    assertThat(shipped()).contains(line);
    assertThat(problems(shipped().replace(line, "")))
        .anySatisfy(problem ->
            assertThat(problem.toString()).contains(entry.substring(0, entry.indexOf(':'))));
  }

  @Test
  void progressionValuesAreValidated() throws IOException {
    assertThat(
            problems(shipped().replace("fullDifficultyAfter: PT150H", "fullDifficultyAfter: PT0S")))
        .anySatisfy(problem -> assertThat(problem.toString()).contains("fullDifficultyAfter"));
    assertThat(problems(shipped().replace("easeExponent: 2.0", "easeExponent: 0.5")))
        .anySatisfy(problem -> assertThat(problem.toString()).contains("easeExponent"));
    assertThat(problems(shipped().replace("playerDamageAtFull: 1.5", "playerDamageAtFull: 0.5")))
        .anySatisfy(problem -> assertThat(problem.toString()).contains("playerDamageAtFull"));
    assertThat(problems(shipped().replace("progression:\n", "progress:\n"))).isNotEmpty();
  }

  @Test
  void unknownKeysAndBadValuesAreRejected() throws IOException {
    assertThat(problems(shipped() + "\nextra: true\n")).isNotEmpty();
    assertThat(problems(shipped().replace("  calmFor: PT6H\n", ""))).isNotEmpty();
    assertThat(problems(shipped().replace("normalAfter: PT12H", "normalAfter: PT3H"))).isNotEmpty();
    assertThat(problems(shipped().replace("  finalMaxAggro: 8\n", ""))).isNotEmpty();
    assertThat(problems(shipped().replace("finalMaxAggro: 8", "finalMaxAggro: 2")))
        .anySatisfy(problem -> assertThat(problem.toString()).contains("finalMaxAggro"));
    assertThat(problems(shipped().replace("finalMaxAggro: 8", "finalMaxAggro: 17")))
        .anySatisfy(problem -> assertThat(problem.toString()).contains("finalMaxAggro"));
    assertThat(
            problems(
                shipped().replace("initialDamageMultiplier: 0.1", "initialDamageMultiplier: 0")))
        .isEmpty();
    assertThat(problems(shipped().replace("cap: 100", "cap: 1")))
        .anySatisfy(problem -> assertThat(problem.toString()).contains("cap"));
    assertThat(problems(shipped().replace("    MAX_HEALTH: 0.8\n", "")))
        .anySatisfy(problem -> assertThat(problem.toString()).contains("MAX_HEALTH"));
    assertThat(problems(shipped().replace("policy: BLOCK_NATURAL", "policy: SOMETIMES")))
        .isNotEmpty();
    assertThat(problems(shipped().replace("\"#22E76B\"", "green"))).isNotEmpty();
    assertThat(problems(shipped().replace("{ from: 30, color", "{ from: 101, color")))
        .anySatisfy(problem -> assertThat(problem.toString()).contains("above the level cap"));
  }

  static final Nameplate PLATE =
      new Nameplate(
          true,
          false,
          List.of(
              new Nameplate.ColorBand(1, "#22E76B"),
              new Nameplate.ColorBand(10, "#FFCD56"),
              new Nameplate.ColorBand(30, "#F2003D")));

  @ParameterizedTest
  @CsvSource({
    "1, #22E76B",
    "9, #22E76B",
    "10, #FFCD56",
    "29, #FFCD56",
    "30, #F2003D",
    "50, #F2003D"
  })
  void nameplateColorsChangeAtEachBandsFirstLevel(int level, String color) {
    assertThat(PLATE.colorFor(level)).isEqualTo(color);
  }

  @Test
  void nameplateBandsMustStartAtOneAndGrow() {
    assertThatThrownBy(() -> new Nameplate(true, false, List.of())).hasMessageContaining("level 1");
    assertThatThrownBy(
            () -> new Nameplate(true, false, List.of(new Nameplate.ColorBand(2, "#FFFFFF"))))
        .hasMessageContaining("level 1");
    assertThatThrownBy(() ->
            new Nameplate(
                true,
                false,
                List.of(
                    new Nameplate.ColorBand(1, "#FFFFFF"), new Nameplate.ColorBand(1, "#000000"))))
        .hasMessageContaining("ordered");
    assertThatThrownBy(() -> new Nameplate.ColorBand(0, "#FFFFFF")).hasMessageContaining("level");
    assertThatThrownBy(() -> new Nameplate.ColorBand(1, "#FFF")).hasMessageContaining("#RRGGBB");
  }

  @Test
  void anchorsNeedAWorld() {
    assertThatThrownBy(() -> new AdminRegions.Anchor(" ", 0, 0, 0)).hasMessageContaining("world");
  }
}
