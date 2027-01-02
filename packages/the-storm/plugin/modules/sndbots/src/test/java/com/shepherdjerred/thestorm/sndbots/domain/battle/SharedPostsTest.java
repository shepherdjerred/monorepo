package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.map.MapBaker;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticTown;
import com.shepherdjerred.thestorm.sndbots.domain.map.Workshare;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class SharedPostsTest {

  /** Every piece on whichever thread is free, in no set order. */
  private static final Workshare MANY =
      (count, piece) -> IntStream.range(0, count).parallel().forEach(piece);

  @Test
  void sharingTheWalksDoesNotShowInTheGround() {
    var town = new SyntheticTown(6, 6, 64, 5);
    var nav = MapBaker.bake("battle", town, town.bases());
    var ground = Posts.of(nav, MANY);
    assertThat(ground).isEqualTo(Posts.of(nav));
    assertThat(ground.posts()).hasSizeGreaterThan(20);
    assertThat(ground.walks().keySet()).isEqualTo(ground.posts().keySet());
  }
}
