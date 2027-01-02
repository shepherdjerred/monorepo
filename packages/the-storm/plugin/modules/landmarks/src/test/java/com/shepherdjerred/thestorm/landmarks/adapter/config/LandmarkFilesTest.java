package com.shepherdjerred.thestorm.landmarks.adapter.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.landmarks.domain.loot.LootFile;
import com.shepherdjerred.thestorm.landmarks.domain.step.Boss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Climb;
import com.shepherdjerred.thestorm.landmarks.domain.step.Crossing;
import com.shepherdjerred.thestorm.landmarks.domain.step.Dials;
import com.shepherdjerred.thestorm.landmarks.domain.step.Halls;
import com.shepherdjerred.thestorm.landmarks.domain.step.Rooms;
import com.shepherdjerred.thestorm.landmarks.domain.step.Step;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormBoss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Waves;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import org.junit.jupiter.api.Test;

/** The settings that the server ships. */
final class LandmarkFilesTest {
  private final LandmarkFiles files =
      LandmarkFiles.load(Path.of("../../../server/owned/plugins/TheStorm"));

  @Test
  void everyLandmarkHasItsSteps() {
    assertThat(steps("storm-spire")).hasExactlyElementsOfTypes(Climb.class, StormBoss.class);
    assertThat(steps("root-hollow")).hasExactlyElementsOfTypes(Waves.class);
    assertThat(((Waves) steps("root-hollow").getFirst()).horde().waves()).hasSize(5);
    assertThat(steps("sunken-library")).hasExactlyElementsOfTypes(Rooms.class, Waves.class);
    assertThat(steps("inverted-keep")).hasExactlyElementsOfTypes(Halls.class, Boss.class);
    assertThat(steps("frozen-titan")).hasExactlyElementsOfTypes(Climb.class, Boss.class);
    assertThat(steps("clockwork-observatory")).hasExactlyElementsOfTypes(Dials.class);
    assertThat(steps("sky-leviathan")).hasExactlyElementsOfTypes(Crossing.class);
  }

  private List<Step> steps(String kind) {
    return files.landmarks().stream()
        .filter(landmark -> landmark.kind().equals(kind))
        .findFirst()
        .orElseThrow()
        .steps();
  }

  /** No other table gives as many of the best books. */
  @Test
  void theLibraryIsTheBestPlaceForBooks() {
    var loot = files.loot();
    var best = books(loot, "sunken-library-first");
    for (var table : loot.tables().keySet()) {
      if (!table.equals("sunken-library-first")) assertThat(books(loot, table)).isLessThan(best);
    }
    assertThat(books(loot, "sunken-library-again"))
        .isGreaterThan(books(loot, "storm-spire-again"))
        .isGreaterThan(books(loot, "root-hollow-again"));
  }

  private static double books(LootFile loot, String table) {
    return loot.expected(table).entrySet().stream()
        .filter(item -> item.getKey().matches("book:[345]"))
        .mapToDouble(Map.Entry::getValue)
        .sum();
  }

  @Test
  void repeatsAndChestsAreWorthFarLessThanAFirstWin() {
    var loot = files.loot();
    for (var reward : loot.rewards().values()) {
      assertThat(loot.value(reward.again())).isLessThan(loot.value(reward.first()) / 3);
    }
    var best =
        loot.rewards().values().stream().mapToDouble(r -> loot.value(r.first())).min().orElse(0);
    assertThat(loot.value("wreck-vault")).isLessThan(best);
    assertThat(loot.value("landmark-chest")).isLessThan(best / 4);
    assertThat(loot.value("supplies")).isLessThan(0.5);
  }

  /** Prints what every table gives on average, for whoever tunes the numbers. */
  @Test
  void printsTheValueOfEveryTable() {
    var loot = files.loot();
    var out = new StringBuilder("\nLoot tables, average worth in shards\n");
    for (var table : new TreeSet<>(loot.tables().keySet())) {
      out.append(String.format(Locale.ROOT, "%-20s %6.2f  ", table, loot.value(table)));
      loot.expected(table)
          .forEach(
              (item, amount) -> out.append(String.format(Locale.ROOT, "%s %.2f, ", item, amount)));
      out.append('\n');
    }
    System.out.println(out);
    assertThat(loot.tables().keySet()).allMatch(table -> loot.value(table) > 0);
  }
}
