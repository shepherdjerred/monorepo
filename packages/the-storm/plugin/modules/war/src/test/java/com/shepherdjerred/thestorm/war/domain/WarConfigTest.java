package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;

final class WarConfigTest {

  @Test
  void bigArmiesFightOverMoreOfTheShippedTown() {
    var config =
        ConfigFiles.load(
            Path.of("../../../server/owned/plugins/TheStorm/war.yml"), WarConfig.class);
    var demo = config.demo();
    assertThat(chunks(demo.ground().of(200))).isEqualTo(100);
    assertThat(chunks(demo.ground().of(50))).isEqualTo(42);
    assertThat(config.rules().length().seconds(50)).isEqualTo(840);
  }

  @Test
  void potencyReachesFurtherButHurtsFightersOnlyALittleMore() {
    var bow =
        new WarConfig.BombBow(
            3, 8, List.of(new WarConfig.Potency(1, 5, 2, 1), new WarConfig.Potency(2, 10, 4, 1.2)));
    // Twice the power would double the damage; this leaves a fifth more.
    assertThat(bow.harm(0)).isEqualTo(1);
    assertThat(4.0 / 2 * bow.harm(1)).isEqualTo(1.2);
  }

  @Test
  void theLeastPotencyIsTheMeasureOfTheOthers() {
    var potencies = List.of(new WarConfig.Potency(1, 5, 2, 2));
    assertThatThrownBy(() -> new WarConfig.BombBow(3, 8, potencies))
        .isInstanceOf(IllegalArgumentException.class);
  }

  private static int chunks(WarConfig.Area area) {
    return (area.to().x() - area.from().x() + 1) * (area.to().z() - area.from().z() + 1);
  }
}
