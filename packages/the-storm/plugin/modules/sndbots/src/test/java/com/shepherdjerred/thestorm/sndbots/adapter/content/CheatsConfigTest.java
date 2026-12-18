package com.shepherdjerred.thestorm.sndbots.adapter.content;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * The shipped bot cheats section loads with its stat buffs, every key is required and bounded, an
 * unknown key is refused, and the lever cheat limits are pinned to the code like the rest of the
 * curve table.
 */
final class CheatsConfigTest {

  @TempDir Path directory;

  private static Path shipped() {
    var path = System.getProperty("thestorm.rwfbots.config");
    assertThat(path).as("the build passes the shipped config").isNotNull();
    return Path.of(path);
  }

  private void refused(String from, String to, String message) throws IOException {
    var yaml = Files.readString(shipped());
    assertThat(yaml).contains(from);
    var file = directory.resolve("sndbots.yml");
    Files.writeString(file, yaml.replace(from, to));
    assertThatThrownBy(() -> ConfigFiles.load(file, SndBotsConfig.class))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining(message);
  }

  @Test
  void theShippedStatBuffsLoad() {
    var buffs = ConfigFiles.load(shipped(), SndBotsConfig.class).cheats().statBuffs();
    assertThat(buffs.damageDealtMultiplier()).isEqualTo(1.5);
    assertThat(buffs.damageTakenMultiplier()).isEqualTo(0.6);
    assertThat(buffs.speedAmplifier()).isZero();
    assertThat(buffs.bowFullDrawTicks()).isEqualTo(14);
    assertThat(buffs.pace()).isEqualTo(1.2);
  }

  @Test
  void aDamageBuffOutsideItsRangeIsRefused() throws IOException {
    refused(
        "    damageDealtMultiplier: 1.5",
        "    damageDealtMultiplier: 3.0",
        "cheats.statBuffs.damageDealtMultiplier must be 1..2");
    refused(
        "    damageTakenMultiplier: 0.6",
        "    damageTakenMultiplier: 0.4",
        "cheats.statBuffs.damageTakenMultiplier must be 0.5..1");
  }

  @Test
  void aBowDrawOrSpeedOutsideItsRangeIsRefused() throws IOException {
    refused(
        "    bowFullDrawTicks: 14",
        "    bowFullDrawTicks: 25",
        "cheats.statBuffs.bowFullDrawTicks must be 1..20");
    refused("    speedAmplifier: 0", "    speedAmplifier: 5", "cheats.statBuffs.speedAmplifier");
  }

  @Test
  void aMissingStatBuffIsRefused() throws IOException {
    refused("    speedAmplifier: 0\n", "", "speedAmplifier");
  }

  @Test
  void anUnknownStatBuffIsRefused() throws IOException {
    refused("    bowFullDrawTicks: 14", "    bowFullDrawTicks: 14\n    jumpBoost: 1", "jumpBoost");
  }

  @Test
  void aCheatLimitThatDisagreesWithTheCodeIsRefused() throws IOException {
    refused("cheatLimit: 50.0", "cheatLimit: 40.0", "reactionMs is pinned");
  }
}
