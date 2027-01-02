package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class ComparisonTest {

  private static final Comparison.Heights HEIGHTS = new Comparison.Heights(-16, 32);

  /** A chunk of air with a few blocks in it. */
  private static final class Chunk implements Comparison.Blocks<String> {

    private record At(int x, int y, int z) {}

    private final Map<At, String> blocks = new HashMap<>();
    private int read;

    Chunk with(int x, int y, int z, String block) {
      blocks.put(new At(x, y, z), block);
      return this;
    }

    @Override
    public boolean empty(int section) {
      return blocks.keySet().stream().noneMatch(at -> Math.floorDiv(at.y() + 16, 16) == section);
    }

    @Override
    public String at(int x, int y, int z) {
      read++;
      return blocks.getOrDefault(new At(x, y, z), "air");
    }
  }

  private static List<Comparison.Change<String>> changes(Chunk before, Chunk now) {
    return Comparison.changes(new Tile(-1, 2), before, now, HEIGHTS);
  }

  @Test
  void sameGroundHasNothingToPutBack() {
    var before = new Chunk().with(1, 5, 2, "stairs[facing=east]");
    var now = new Chunk().with(1, 5, 2, "stairs[facing=east]");
    assertThat(changes(before, now)).isEmpty();
  }

  @Test
  void whatWasThereComesBackAtItsPlaceInTheWorld() {
    var before = new Chunk().with(15, 5, 0, "stairs[facing=east]");
    var now = new Chunk().with(15, 5, 0, "stairs[facing=west]");
    assertThat(changes(before, now))
        .containsExactly(new Comparison.Change<>(-1, 5, 32, "stairs[facing=east]"));
  }

  @Test
  void aGoneBlockComesBackAndAnAddedOneGoes() {
    var before = new Chunk().with(0, -16, 0, "stone");
    var now = new Chunk().with(0, 31, 0, "water[level=3]");
    assertThat(changes(before, now))
        .containsExactly(
            new Comparison.Change<>(-16, -16, 32, "stone"),
            new Comparison.Change<>(-16, 31, 32, "air"));
  }

  @Test
  void changesComeFromTheBottomUp() {
    var before = new Chunk().with(3, 20, 3, "torch").with(3, 19, 3, "stone").with(9, 2, 9, "sand");
    assertThat(changes(before, new Chunk()))
        .extracting(Comparison.Change::y)
        .containsExactly(2, 19, 20);
  }

  @Test
  void airIsNotLookedAt() {
    var before = new Chunk().with(0, 0, 0, "stone");
    changes(before, new Chunk());
    assertThat(before.read).isEqualTo(16 * 16 * 16);
  }

  @Test
  void aWorldIsWholeSectionsHigh() {
    assertThatThrownBy(() -> new Comparison.Heights(0, 20))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
