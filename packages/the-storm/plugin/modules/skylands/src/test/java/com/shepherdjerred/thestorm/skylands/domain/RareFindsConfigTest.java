package com.shepherdjerred.thestorm.skylands.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import java.nio.file.Path;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class RareFindsConfigTest {
  @Test
  void theShippedFileMakesFindsNinetyPercentRarerExceptFromThreeBosses() {
    var config =
        ConfigFiles.load(
            Path.of("../../../server/owned/plugins/TheStorm/rare-finds.yml"),
            RareFindsConfig.class);
    assertThat(config)
        .isEqualTo(new RareFindsConfig(0.1, Set.of("ENDER_DRAGON", "WITHER", "ELDER_GUARDIAN")));
  }
}
