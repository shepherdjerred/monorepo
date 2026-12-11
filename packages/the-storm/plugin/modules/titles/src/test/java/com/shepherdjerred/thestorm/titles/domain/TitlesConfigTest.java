package com.shepherdjerred.thestorm.titles.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import java.nio.file.Path;
import java.time.ZoneId;
import java.util.List;
import org.junit.jupiter.api.Test;

final class TitlesConfigTest {

  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/titles.yml");

  @Test
  void shippedConfigShowsDatesInPacificTime() {
    var config = ConfigFiles.load(SHIPPED, TitlesConfig.class);

    assertThat(config.zone()).isEqualTo(ZoneId.of("America/Los_Angeles"));
    assertThat(config.granted())
        .extracting(GrantedTitle::id)
        .containsExactly("conned", "scientist", "city-guard");
  }

  @Test
  void missingUnknownAndInvalidZonesFail() {
    assertThat(
            StrictYaml.parse("titles.yml", "timezone: UTC\ngranted: []\n", TitlesConfig.class)
                .isOk())
        .isTrue();
    assertThat(StrictYaml.parse("titles.yml", "{}\n", TitlesConfig.class).isOk()).isFalse();
    assertThat(
            StrictYaml.parse(
                    "titles.yml", "timezone: UTC\ngranted: []\nextra: true\n", TitlesConfig.class)
                .isOk())
        .isFalse();
    assertThat(
            StrictYaml.parse(
                    "titles.yml", "timezone: Mars/Olympus\ngranted: []\n", TitlesConfig.class)
                .isOk())
        .isFalse();
  }

  @Test
  void grantedIdsCannotShadowBuiltinTitles() {
    var config =
        new TitlesConfig(
            "UTC", List.of(new GrantedTitle("staff", "Staff", "Staff", "Complete a quest")));

    assertThatThrownBy(config::catalog)
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("staff");
  }
}
