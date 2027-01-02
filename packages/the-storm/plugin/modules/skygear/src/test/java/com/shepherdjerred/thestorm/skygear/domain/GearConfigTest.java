package com.shepherdjerred.thestorm.skygear.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class GearConfigTest {

  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/skygear.json");

  @TempDir Path directory;

  @Test
  void theSkywrightSellsEveryMovementItem() {
    var config = ConfigFiles.load(SHIPPED, GearConfig.class);

    var sold =
        config.goods().trades().stream()
            .map(GearConfig.Trade::gives)
            .collect(Collectors.toUnmodifiableSet());

    assertThat(sold)
        .contains(GearKind.WIND_CHARM, GearKind.UPDRAFT_JAR, GearKind.UPDRAFT_VENT)
        .containsAll(Arrays.stream(GearKind.values()).filter(GearKind::isHook).toList())
        .containsAll(Arrays.stream(GearKind.values()).filter(GearKind::isBridge).toList());
  }

  @Test
  void everyTradeCostsSkyglass() {
    var config = ConfigFiles.load(SHIPPED, GearConfig.class);

    assertThat(config.goods().trades())
        .allSatisfy(trade ->
            assertThat(trade.costs()).extracting(GearConfig.Cost::item).contains("SKYGLASS"));
  }

  @Test
  void aTradeWithAMisspelledItemStopsTheServer() throws Exception {
    rejects("\"item\": \"ROOT_CLAW\"", "\"item\": \"ROOT_CLAWS\"");
  }

  @Test
  void aMissingHookStopsTheServer() throws Exception {
    rejects("\"GRAPPLING_HOOK_3\": { \"range\"", "\"UPDRAFT_JAR\": { \"range\"");
  }

  @Test
  void aNumberThatHelpsFlyingStopsTheServer() throws Exception {
    rejects("\"boostShare\": 0.25", "\"boostShare\": 1.5");
  }

  @Test
  void aBuiltItemCannotBeAPriceBecauseEachOneIsDifferent() {
    var trade =
        new GearConfig.Trade(GearKind.SKYGLASS, 1, List.of(new GearConfig.Cost("UPDRAFT_VENT", 1)));
    var looks = ConfigFiles.load(SHIPPED, GearConfig.class).goods().looks();

    assertThatThrownBy(() -> new GearConfig.Goods(looks, List.of(trade)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("serial number");
  }

  private void rejects(String shipped, String broken) throws Exception {
    var text = Files.readString(SHIPPED);
    assertThat(text).contains(shipped);
    var file = Files.writeString(directory.resolve("skygear.json"), text.replace(shipped, broken));

    assertThatThrownBy(() -> ConfigFiles.load(file, GearConfig.class))
        .isInstanceOf(IllegalStateException.class);
  }
}
