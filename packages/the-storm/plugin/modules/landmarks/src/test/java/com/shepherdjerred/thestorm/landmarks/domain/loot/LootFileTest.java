package com.shepherdjerred.thestorm.landmarks.domain.loot;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.landmarks.domain.loot.LootFile.Entry;
import com.shepherdjerred.thestorm.landmarks.domain.loot.LootFile.Reward;
import com.shepherdjerred.thestorm.landmarks.domain.loot.LootFile.Roll;
import java.util.List;
import java.util.Map;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

final class LootFileTest {
  private static final Roll SHARDS = new Roll(1, 1, List.of(new Entry("shard", 1, 2, 4)));
  private static final Roll LUCK =
      new Roll(1, 3, List.of(new Entry("book:5", 1, 1, 1), new Entry("nothing", 3, 0, 0)));

  private static LootFile file(Map<String, List<Roll>> tables) {
    return new LootFile(Map.of("shard", 1.0, "book:5", 10.0), tables, Map.of(), Map.of());
  }

  @Test
  void drawsComeCloseToTheExpectedAmounts() {
    var loot = file(Map.of("a", List.of(SHARDS, LUCK)));
    assertThat(loot.expected("a")).isEqualTo(Map.of("shard", 3.0, "book:5", 0.5));
    assertThat(loot.value("a")).isEqualTo(8);
    var random = new SplittableRandom(3);
    var total = 0.0;
    for (var k = 0; k < 20_000; k++) {
      for (var won : loot.roll("a", random)) {
        total += won.amount() * (won.prize().kind() == Prize.Kind.BOOK ? 10 : 1);
      }
    }
    assertThat(total / 20_000).isCloseTo(8, within(0.2));
  }

  @Test
  void badTablesAreRefused() {
    assertThatThrownBy(() -> new Entry("shard", 0, 1, 1)).hasMessageContaining("weight");
    assertThatThrownBy(() -> new Entry("shard", 1, 2, 65)).hasMessageContaining("amounts");
    assertThatThrownBy(() -> new Entry("book:6", 1, 1, 1)).hasMessageContaining("book:6");
    assertThatThrownBy(() -> new Roll(2, 1, List.of(new Entry("shard", 1, 1, 1))))
        .hasMessageContaining("roll");
    var unpriced = new Roll(1, 1, List.of(new Entry("minecraft:bread", 1, 1, 1)));
    assertThatThrownBy(() -> file(Map.of("a", List.of(unpriced)))).hasMessageContaining("no worth");
    assertThatThrownBy(() ->
            new LootFile(
                Map.of("shard", 1.0),
                Map.of("a", List.of(SHARDS)),
                Map.of("storm-spire", new Reward("a", "b", false)),
                Map.of()))
        .hasMessageContaining("called b");
  }
}
