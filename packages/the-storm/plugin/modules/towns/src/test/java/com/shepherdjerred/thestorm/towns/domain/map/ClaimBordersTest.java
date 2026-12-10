package com.shepherdjerred.thestorm.towns.domain.map;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.map.ClaimBorders.Holder;
import com.shepherdjerred.thestorm.towns.domain.map.ClaimBorders.Segment;
import com.shepherdjerred.thestorm.towns.domain.map.ClaimBorders.Side;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Borders run along chunk edges wherever the holders on either side differ. */
final class ClaimBordersTest {

  private static final UUID VIEWER = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  private static final UUID OTHER_MEMBER = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  private static final Holder TOWN_A =
      new Holder(UUID.fromString("00000000-0000-0000-0000-000000000001"), Optional.empty());
  private static final Holder TOWN_B =
      new Holder(UUID.fromString("00000000-0000-0000-0000-000000000002"), Optional.empty());
  private static final Holder VIEWERS_OWN = new Holder(TOWN_A.townId(), Optional.of(VIEWER));

  private final Map<ChunkPos, Holder> held = new HashMap<>();

  private void hold(Holder holder, int... xz) {
    for (var i = 0; i < xz.length; i += 2) {
      held.put(chunk(xz[i], xz[i + 1]), holder);
    }
  }

  private static ChunkPos chunk(int x, int z) {
    return new ChunkPos("world", x, z);
  }

  private List<Segment> around(int x, int z, int radius) {
    return ClaimBorders.around(chunk(x, z), radius, pos -> Optional.ofNullable(held.get(pos)));
  }

  @Test
  void oneChunkHasFourSides() {
    hold(TOWN_A, 2, -1);

    assertThat(around(2, -1, 0))
        .containsExactlyInAnyOrder(
            new Segment(TOWN_A, Side.NORTH, -16, 32, 48),
            new Segment(TOWN_A, Side.SOUTH, 0, 32, 48),
            new Segment(TOWN_A, Side.WEST, 32, -16, 0),
            new Segment(TOWN_A, Side.EAST, 48, -16, 0));
  }

  @Test
  void wildernessAloneHasNoBorders() {
    assertThat(around(0, 0, 3)).isEmpty();
  }

  @Test
  void anLShapeMergesStraightRunsAndSkipsInnerEdges() {
    hold(TOWN_A, 0, 0, 1, 0, 0, 1);

    assertThat(around(0, 0, 2))
        .containsExactlyInAnyOrder(
            new Segment(TOWN_A, Side.NORTH, 0, 0, 32),
            new Segment(TOWN_A, Side.SOUTH, 16, 16, 32),
            new Segment(TOWN_A, Side.SOUTH, 32, 0, 16),
            new Segment(TOWN_A, Side.WEST, 0, 0, 32),
            new Segment(TOWN_A, Side.EAST, 32, 0, 16),
            new Segment(TOWN_A, Side.EAST, 16, 16, 32));
  }

  @Test
  void aGapSplitsARunInTwo() {
    hold(TOWN_A, 0, 0, 2, 0);

    assertThat(around(1, 0, 1))
        .filteredOn(segment -> segment.side() == Side.NORTH)
        .containsExactlyInAnyOrder(
            new Segment(TOWN_A, Side.NORTH, 0, 0, 16), new Segment(TOWN_A, Side.NORTH, 0, 32, 48));
  }

  @Test
  void twoTownsThatTouchEachDrawTheSharedEdge() {
    hold(TOWN_A, 0, 0);
    hold(TOWN_B, 1, 0);

    var segments = around(0, 0, 1);

    assertThat(segments).hasSize(8);
    assertThat(segments)
        .contains(
            new Segment(TOWN_A, Side.EAST, 16, 0, 16), new Segment(TOWN_B, Side.WEST, 16, 0, 16));
  }

  @Test
  void landAtTheRadiusEdgeEndsOnlyWhereItReallyEnds() {
    // (1, 0) is the last chunk in reach; its neighbour (2, 0) is held too, so no border runs
    // between them, and (2, 0)'s own borders lie outside the view.
    hold(TOWN_A, 1, 0, 2, 0);
    hold(TOWN_B, 5, 5);

    assertThat(around(0, 0, 1))
        .containsExactlyInAnyOrder(
            new Segment(TOWN_A, Side.NORTH, 0, 16, 32),
            new Segment(TOWN_A, Side.SOUTH, 16, 16, 32),
            new Segment(TOWN_A, Side.WEST, 16, 0, 16));
  }

  @Test
  void aPersonalChunkInsideAHoldingIsOutlinedOnBothSides() {
    for (var x = 0; x < 3; x++) {
      for (var z = 0; z < 3; z++) {
        hold(TOWN_A, x, z);
      }
    }
    hold(VIEWERS_OWN, 1, 1);

    var segments = around(1, 1, 1);

    assertThat(segments)
        .filteredOn(segment -> segment.holder().equals(VIEWERS_OWN))
        .containsExactlyInAnyOrder(
            new Segment(VIEWERS_OWN, Side.NORTH, 16, 16, 32),
            new Segment(VIEWERS_OWN, Side.SOUTH, 32, 16, 32),
            new Segment(VIEWERS_OWN, Side.WEST, 16, 16, 32),
            new Segment(VIEWERS_OWN, Side.EAST, 32, 16, 32));
    assertThat(segments)
        .filteredOn(segment -> segment.holder().equals(TOWN_A))
        .containsExactlyInAnyOrder(
            new Segment(TOWN_A, Side.NORTH, 0, 0, 48),
            new Segment(TOWN_A, Side.SOUTH, 48, 0, 48),
            new Segment(TOWN_A, Side.WEST, 0, 0, 48),
            new Segment(TOWN_A, Side.EAST, 48, 0, 48),
            new Segment(TOWN_A, Side.SOUTH, 16, 16, 32),
            new Segment(TOWN_A, Side.NORTH, 32, 16, 32),
            new Segment(TOWN_A, Side.EAST, 16, 16, 32),
            new Segment(TOWN_A, Side.WEST, 32, 16, 32));
  }

  @Test
  void aViewerSeesOnlyTheirOwnPersonalChunksApart() {
    var town = TOWN_A.townId();
    var mine = new Claim(chunk(0, 0), town, ClaimFlags.none()).withResident(Optional.of(VIEWER));
    var theirs =
        new Claim(chunk(1, 0), town, ClaimFlags.none()).withResident(Optional.of(OTHER_MEMBER));
    var shared = new Claim(chunk(2, 0), town, ClaimFlags.none());

    assertThat(Holder.seenBy(mine, VIEWER)).isEqualTo(VIEWERS_OWN);
    assertThat(Holder.seenBy(theirs, VIEWER)).isEqualTo(TOWN_A);
    assertThat(Holder.seenBy(shared, VIEWER)).isEqualTo(TOWN_A);
  }
}
