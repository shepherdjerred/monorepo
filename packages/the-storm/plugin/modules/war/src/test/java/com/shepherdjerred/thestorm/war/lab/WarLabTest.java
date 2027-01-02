package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.War;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Whole wars, fought through the bots' real think loop. */
@Tag("simulation")
final class WarLabTest {

  private static final WarLab.Ground GROUND = WarLab.Ground.of(Town.hamlet(), LabMain.SHIPPED);

  private static WarLab.Result fight(String course, int seconds, long seed) {
    return WarLab.run(
        GROUND, new WarLab.Fight(Course.named(course).sized(12), Gear.IRON, seconds), seed);
  }

  private static String json(WarLab.Result result) {
    return result.replay().json(result.card());
  }

  @Test
  void attackersTakeATownNobodyDefends() {
    var card = fight("drill", 30, 1).card();
    assertThat(card.outcome().ending()).isEqualTo(War.Ending.CONQUERED);
    assertThat(card.outcome().seconds()).isLessThan(60);
    assertThat(card.outcome().captured()).isBetween(5, 6);
    assertThat(card.losses().attackers() + card.losses().defenders()).isZero();
    assertThat(card.stuckShare()).isZero();
    assertThat(card.losses().toil().alive()).isPositive();
    assertThat(card.bots().trouble().stuckTicks()).isZero();
    assertThat(card.detour()).isBetween(0.9, 1.5);
  }

  @Test
  void twoSidesFightUntilOneHasWon() {
    var card = fight("battle", 30, 1).card();
    assertThat(card.losses().attackers()).isPositive();
    assertThat(card.losses().defenders()).isPositive();
  }

  @Test
  void theSameSeedIsTheSameBattleAndAnotherIsNot() {
    var first = fight("shelled", 16, 7);
    var again = fight("shelled", 16, 7);
    assertThat(again.hash()).isEqualTo(first.hash());
    assertThat(json(again)).isEqualTo(json(first));
    assertThat(fight("shelled", 16, 8).hash()).isNotEqualTo(first.hash());
  }

  /** Java orders its unordered sets and maps differently each time it starts. */
  @Test
  void theSameSeedIsTheSameBattleInAnotherProcess(@TempDir Path directory) throws Exception {
    var java = Path.of(System.getProperty("java.home"), "bin", "java").toString();
    var lab =
        new ProcessBuilder(
                java,
                "-cp",
                System.getProperty("java.class.path"),
                LabMain.class.getName(),
                "shelled",
                "--town",
                "hamlet",
                "--size",
                "12",
                "--seconds",
                "16",
                "--from",
                "7",
                "--replay",
                directory.toString())
            .inheritIO()
            .start();
    assertThat(lab.waitFor()).isZero();
    var other = Files.readString(directory.resolve("shelled-7.json"));
    assertThat(other).isEqualTo(json(fight("shelled", 16, 7)));
  }
}
