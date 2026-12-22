package com.shepherdjerred.thestorm.titles.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import java.nio.file.Path;
import java.time.ZoneId;
import org.junit.jupiter.api.Test;

final class TitlesConfigTest {

  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/titles.yml");

  @Test
  void shippedConfigShowsDatesInPacificTime() {
    var config = ConfigFiles.load(SHIPPED, TitlesConfig.class);

    assertThat(config.zone()).isEqualTo(ZoneId.of("America/Los_Angeles"));
    assertThat(config.granted())
        .extracting(GrantedTitle::id)
        .containsExactly(
            "conned",
            "scientist",
            "city-guard",
            "vigil_keeper",
            "hearthbearer",
            "solstice_watch",
            "frost_angler",
            "heartfinder",
            "cloverkeeper",
            "eggsleuth",
            "bloomkeeper",
            "sunward",
            "skyfire_champion",
            "deepwater_champion",
            "harvester",
            "feast_maker",
            "lantern_hunter");
  }

  @Test
  void missingUnknownAndInvalidZonesFail() {
    assertThat(
            StrictYaml.parse("titles.yml", "timezone: UTC\ngranted: []\n", TitlesConfig.class)
                .isOk())
        .isTrue();
    assertThat(StrictYaml.parse("titles.yml", "granted: []\n", TitlesConfig.class).isOk())
        .isFalse();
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
}
