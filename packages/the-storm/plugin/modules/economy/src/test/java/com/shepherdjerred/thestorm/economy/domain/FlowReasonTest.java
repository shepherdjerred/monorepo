package com.shepherdjerred.thestorm.economy.domain;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class FlowReasonTest {

  @ParameterizedTest
  @CsvSource({
    "starting-balance, STARTING_BALANCE",
    "Skill milestone: skill:mining:lv10, SKILLS",
    "eco-give by Example, STAFF",
    "eco-set, STAFF",
    "quest:example, QUESTS",
    "seasonal winter_vigil hunt/presents/5, SEASONAL",
    "seasonal shop crystal exchange, SEASONAL",
    "shop:12:buy, SHOPS",
    "shop:catalog:example:buy, SHOPS",
    "shop:create:12, SHOPS",
    "refund:shop:12:buy, SHOPS",
    "arena:daily:wave5, ARENA",
    "rwf:kit:longbow, SEARCH_AND_DESTROY",
    "track:mechanic:2, TRACKS",
    "track-refund:mechanic:2, TRACKS",
    "teleport:refund:home, TELEPORTS",
    "rtp refund, TELEPORTS",
    "plot:12:week, PLOT_RENT",
    "town:outpost:example:world:1, TOWNS",
    "lock:12, LOCKS",
    "economy:crystal-rebalance, REBALANCE",
    "shopping spree, OTHER",
    "Example, OTHER"
  })
  void idsAndNamesAreDropped(String reason, FlowReason expected) {
    assertThat(FlowReason.of(reason)).isEqualTo(expected);
  }

  @Test
  void aLabelIsItsOwnReason() {
    for (var reason : FlowReason.values()) {
      assertThat(FlowReason.of(reason.label())).isEqualTo(reason);
    }
  }
}
