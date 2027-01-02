package com.shepherdjerred.thestorm.sndbots.domain.work;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Breaking takes its time and stops when it should; placing uses up what was dug. */
final class HandiworkTest {

  private static final BlockPos WALL = new BlockPos(2, 1, 0);
  private static final int TICKS = 8;
  private static final Handiwork.Body CALM = new Handiwork.Body(new Vec3(0.5, 1.62, 0.5), 20, 0);

  private final Map<BlockPos, String> blocks = new HashMap<>(Map.of(WALL, "stone"));
  private final Map<BlockPos, Double> cracks = new HashMap<>();
  private final List<String> heard = new ArrayList<>();
  private boolean allowed = true;
  private boolean armed = true;
  private long tick;

  private final Handiwork<String> hands =
      new Handiwork<>(
          new Handiwork.Site<>() {
            @Override
            public String at(BlockPos cell) {
              return blocks.getOrDefault(cell, "air");
            }

            @Override
            public boolean breakable(BlockPos cell) {
              return blocks.containsKey(cell);
            }

            @Override
            public double wield(BlockPos cell) {
              armed = false;
              return 1.0 / TICKS;
            }

            @Override
            public void strike(BlockPos cell, boolean aloud) {
              heard.add(aloud ? "thud" : "swing");
            }

            @Override
            public void crack(BlockPos cell, double done) {
              if (done == 0) cracks.remove(cell);
              else cracks.put(cell, done);
            }

            @Override
            public boolean take(BlockPos cell) {
              if (allowed) blocks.remove(cell);
              return allowed;
            }

            @Override
            public boolean fits(BlockPos cell) {
              return !blocks.containsKey(cell);
            }

            @Override
            public boolean put(BlockPos cell) {
              if (allowed) blocks.put(cell, "cobblestone");
              return allowed;
            }

            @Override
            public void rest() {
              armed = true;
            }
          });

  private void dig(int ticks) {
    dig(ticks, CALM);
  }

  private void dig(int ticks, Handiwork.Body body) {
    for (var n = 0; n < ticks; n++) hands.tick(body, List.of(new BodyCommand.Break(WALL)), tick++);
  }

  private void place(BlockPos cell) {
    hands.tick(CALM, List.of(new BodyCommand.Place(cell)), tick++);
  }

  private void assertStopped() {
    assertThat(cracks).isEmpty();
    assertThat(armed).isTrue();
    // And it starts over.
    dig(TICKS - 1);
    assertThat(blocks).containsKey(WALL);
    dig(1);
    assertThat(blocks).doesNotContainKey(WALL);
  }

  @Test
  void aBlockBreaksAfterItsTimeAndIsKept() {
    dig(TICKS - 1);
    assertThat(blocks).containsKey(WALL);
    assertThat(cracks).containsKey(WALL);
    assertThat(armed).isFalse();
    dig(1);
    assertThat(blocks).isEmpty();
    assertThat(cracks).isEmpty();
    assertThat(armed).isTrue();
    assertThat(hands.blocks()).isEqualTo(Handiwork.SUPPLY + 1);
    assertThat(heard).hasSize(TICKS).startsWith("thud", "swing", "swing", "swing", "thud");
  }

  @Test
  void lettingGoStopsIt() {
    dig(5);
    hands.tick(CALM, List.of(), tick++);
    assertStopped();
  }

  @Test
  void movingOutOfReachStopsIt() {
    dig(5);
    dig(1, new Handiwork.Body(new Vec3(-3, 1.62, 0.5), 20, 0));
    assertStopped();
  }

  @Test
  void beingKnockedAwayStopsItButAScratchDoesNot() {
    dig(3);
    dig(2, new Handiwork.Body(CALM.eye(), 19, 0));
    assertThat(cracks).containsKey(WALL);
    dig(1, new Handiwork.Body(CALM.eye(), 15, 0.36));
    assertStopped();
  }

  @Test
  void aBlockThatChangesIsBegunAgain() {
    dig(5);
    blocks.put(WALL, "dirt");
    dig(TICKS - 1);
    assertThat(blocks).containsKey(WALL);
    dig(1);
    assertThat(blocks).isEmpty();
  }

  @Test
  void aBlockThatGoesLeavesNoCrack() {
    dig(5);
    blocks.clear();
    dig(1);
    assertThat(cracks).isEmpty();
    assertThat(armed).isTrue();
    assertThat(hands.blocks()).isEqualTo(Handiwork.SUPPLY);
  }

  @Test
  void whatIsForbiddenStaysAndIsNotKept() {
    allowed = false;
    dig(TICKS);
    place(WALL.up());
    assertThat(blocks).containsOnlyKeys(WALL);
    assertThat(cracks).isEmpty();
    assertThat(hands.blocks()).isEqualTo(Handiwork.SUPPLY);
  }

  @Test
  void nobodyCarriesMoreThanAStack() {
    for (var n = 0; n < Handiwork.MOST; n++) {
      blocks.put(WALL, "stone");
      dig(TICKS);
    }
    assertThat(hands.blocks()).isEqualTo(Handiwork.MOST);
  }

  @Test
  void placingTakesABlockAndAMoment() {
    place(WALL.up());
    place(WALL.up().up());
    assertThat(blocks).containsKey(WALL.up()).doesNotContainKey(WALL.up().up());
    assertThat(hands.blocks()).isEqualTo(Handiwork.SUPPLY - 1);
    tick += Handiwork.PLACE_TICKS;
    place(WALL.up().up());
    assertThat(blocks).containsKey(WALL.up().up());
  }

  @Test
  void nothingIsPlacedOnceTheSupplyIsGone() {
    for (var n = 0; n <= Handiwork.SUPPLY; n++) {
      blocks.remove(WALL);
      place(WALL);
      tick += Handiwork.PLACE_TICKS;
    }
    assertThat(blocks).doesNotContainKey(WALL);
    assertThat(hands.blocks()).isZero();
  }
}
