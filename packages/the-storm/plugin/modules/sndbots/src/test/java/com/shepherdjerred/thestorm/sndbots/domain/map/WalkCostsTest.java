package com.shepherdjerred.thestorm.sndbots.domain.map;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class WalkCostsTest {

  @ParameterizedTest
  @ValueSource(ints = {1, 2, 3})
  void everyCostIsBitForBitTheOneDijkstraFinds(int seed) {
    var town = new SyntheticTown(8, 8, 64, seed);
    var graph = NavGraphBuilder.build(town, town.bases());
    var costs = new WalkCosts(graph);
    for (var from = seed; from < graph.nodeCount(); from += graph.nodeCount() / 20)
      assertThat(costs.from(from)).isEqualTo(graph.costsFrom(from));
  }
}
