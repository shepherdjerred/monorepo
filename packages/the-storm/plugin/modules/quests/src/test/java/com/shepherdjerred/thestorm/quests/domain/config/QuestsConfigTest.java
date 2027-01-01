package com.shepherdjerred.thestorm.quests.domain.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.DayOfWeek;
import java.time.ZoneId;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class QuestsConfigTest {

  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/quests.yml");
  static final QuestsConfig.Labels LABELS =
      new QuestsConfig.Labels("Accept", "Not now", "Hand over", "Back", "Goodbye", "Hi");

  @Test
  void theShippedConfigParses() {
    var config = ConfigFiles.load(SHIPPED, QuestsConfig.class);
    assertThat(config.calendar().zone()).isEqualTo(ZoneId.of("America/Los_Angeles"));
    assertThat(config.calendar().weekStart()).isEqualTo(DayOfWeek.MONDAY);
    assertThat(config.board().npc()).isEqualTo("quest-board");
    assertThat(config.party().activeSeconds()).isEqualTo(60);
    assertThat(config.mainWorld()).isEqualTo("world");
    assertThat(config.placedBlocks())
        .isEqualTo(new QuestsConfig.PlacedBlockSettings(4096, 2_592_000));
    assertThat(config.budget().limit(10)).isEqualTo(30 + 2 * 10);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "  capacity: 4096\n",
        "  retentionSeconds: 2592000\n",
        "placedBlocks:\n  capacity: 4096\n  retentionSeconds: 2592000\n"
      })
  void placedBlockKeysAreRequired(String missing) throws Exception {
    var yaml = Files.readString(SHIPPED).replace(missing, "");
    assertThat(StrictYaml.parse("quests.yml", yaml, QuestsConfig.class).isOk()).isFalse();
  }

  @Test
  void invalidPlacementBoundsAreRejected() {
    assertThatThrownBy(() -> new QuestsConfig.PlacedBlockSettings(0, 60))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new QuestsConfig.PlacedBlockSettings(100_001, 60))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new QuestsConfig.PlacedBlockSettings(4096, 0))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void nonsenseIsRejected() {
    var budget = new QuestsConfig.Budget(25, 100);
    var party = new QuestsConfig.Party(24, 60);
    var board = new QuestsConfig.BoardSettings("board", 3, 1);
    var placed = new QuestsConfig.PlacedBlockSettings(4096, 2_592_000);
    assertThatThrownBy(() ->
            new QuestsConfig(
                "UTC", "MONDAY", "", budget, party, board, placed, 40, 300, 8, 10, LABELS))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            new QuestsConfig(
                "Mars/Olympus",
                "MONDAY",
                "world",
                budget,
                party,
                board,
                placed,
                40,
                300,
                8,
                10,
                LABELS))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            new QuestsConfig(
                "UTC", "FUNDAY", "world", budget, party, board, placed, 40, 300, 8, 10, LABELS))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            new QuestsConfig(
                "UTC", "MONDAY", "world", budget, party, board, placed, 0, 300, 8, 10, LABELS))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            new QuestsConfig(
                "UTC", "MONDAY", "world", budget, party, board, placed, 40, 300, 15, 10, LABELS))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            new QuestsConfig(
                "UTC", "MONDAY", "world", budget, party, board, placed, 40, 300, 8, 0, LABELS))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new QuestsConfig.Budget(-1, 0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new QuestsConfig.Party(500, 60))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new QuestsConfig.Party(24, 0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new QuestsConfig.BoardSettings("", 1, 1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new QuestsConfig.BoardSettings("b", 6, 1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new QuestsConfig.Labels("x".repeat(33), "b", "c", "d", "e", "f"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new QuestsConfig.Labels("a", "b", "c", "d", "e", " "))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(
            new QuestsConfig(
                    "UTC", "sunday", "world", budget, party, board, placed, 40, 300, 8, 10, LABELS)
                .calendar()
                .weekStart())
        .isEqualTo(DayOfWeek.SUNDAY);
  }
}
