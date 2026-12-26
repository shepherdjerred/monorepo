package com.shepherdjerred.thestorm.seasonal.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.offset;
import static org.assertj.core.api.Assertions.tuple;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;

final class ActivityRulesTest {

  private static final List<Reward> COOKIE = List.of(new Reward.Item("COOKIE", 1));
  private static final UUID A = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  private static final UUID B = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  private static final UUID C = UUID.fromString("00000000-0000-0000-0000-00000000000c");
  private static final UUID D = UUID.fromString("00000000-0000-0000-0000-00000000000d");

  @Test
  void huntTiersPayOnceEachAsFindsRise() {
    var tiers = List.of(new HuntTier(3, COOKIE), new HuntTier(6, COOKIE), new HuntTier(12, COOKIE));

    assertThat(HuntRules.reached(tiers, 1, 2)).isEmpty();
    assertThat(HuntRules.reached(tiers, 2, 3)).extracting(HuntTier::finds).containsExactly(3);
    assertThat(HuntRules.reached(tiers, 3, 4)).isEmpty();
    assertThat(HuntRules.reached(tiers, 5, 12)).extracting(HuntTier::finds).containsExactly(6, 12);
    assertThat(HuntRules.next(tiers, 6).map(HuntTier::finds)).contains(12);
    assertThat(HuntRules.next(tiers, 12)).isEmpty();
  }

  @Test
  void goalTiersAndEligibility() {
    var goal =
        new Activity.Goal(
            "light",
            "Light the Vigil",
            "Place lanterns, candles or campfires",
            new Metric.BlocksPlaced(Set.of("LANTERN")),
            10,
            List.of(
                new GoalTier(250, COOKIE), new GoalTier(750, COOKIE), new GoalTier(1500, COOKIE)));

    assertThat(GoalRules.reached(goal.tiers(), 800))
        .extracting(GoalTier::at)
        .containsExactly(250L, 750L);
    assertThat(GoalRules.crossed(goal.tiers(), 249, 800))
        .extracting(GoalTier::at)
        .containsExactly(250L, 750L);
    assertThat(GoalRules.crossed(goal.tiers(), 250, 251)).isEmpty();
    assertThat(GoalRules.next(goal.tiers(), 800).map(GoalTier::at)).contains(1500L);
    assertThat(GoalRules.progress(goal, 750)).isEqualTo(0.5f);
    assertThat(GoalRules.progress(goal, 9000)).isEqualTo(1f);
    assertThat(GoalRules.eligible(goal, 9)).isFalse();
    assertThat(GoalRules.eligible(goal, 10)).isTrue();
  }

  @Test
  void contestTiesShareARankAndKeepTheirPrize() {
    var standings = ContestRanking.rank(Map.of(A, 40L, B, 90L, C, 90L, D, 0L));

    assertThat(standings)
        .extracting(ContestRanking.Standing::player, ContestRanking.Standing::rank)
        .containsExactly(tuple(B, 1), tuple(C, 1), tuple(A, 3));
    var first = new Prize(1, 1, COOKIE);
    var second = new Prize(2, 2, List.of(new Reward.Crystals(5)));
    var awards = ContestRanking.awards(standings, List.of(first, second));
    assertThat(awards)
        .extracting(award -> award.standing().player(), ContestRanking.Award::prize)
        .containsExactly(tuple(B, first), tuple(C, first));
  }

  @Test
  void contestPrizesMustCoverRanksWithoutGaps() {
    var metric = new Metric.FishCaught();
    assertThatThrownBy(
            () -> new Activity.Contest("c", "Derby", metric, List.of(new Prize(2, 3, COOKIE))))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            new Activity.Contest(
                "c", "Derby", metric, List.of(new Prize(1, 1, COOKIE), new Prize(3, 3, COOKIE))))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(
            new Activity.Contest(
                    "c", "Derby", metric, List.of(new Prize(1, 1, COOKIE), new Prize(2, 5, COOKIE)))
                .prizedRanks())
        .isEqualTo(5);
  }

  @Test
  void dropChanceRisesWithLevelUpToItsCap() {
    var drop = new Drop(List.of("ZOMBIE"), 0.05, 0.01, 0.2, "COOKIE", 2);

    assertThat(drop.appliesTo("ZOMBIE")).isTrue();
    assertThat(drop.appliesTo("SKELETON")).isFalse();
    assertThat(drop.chanceAt(0)).isEqualTo(0.05);
    assertThat(drop.chanceAt(10)).isCloseTo(0.15, offset(1e-9));
    assertThat(drop.chanceAt(100)).isEqualTo(0.2);
    assertThat(drop.roll(0, rolling(0.049))).isTrue();
    assertThat(drop.roll(0, rolling(0.05))).isFalse();
    assertThat(drop.roll(10, rolling(0.14))).isTrue();
    assertThatThrownBy(() -> new Drop(List.of("ZOMBIE"), 0.5, 0, 0.2, "COOKIE", 1))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void metricsScoreOnlyTheirSignals() {
    var lanterns = new Metric.BlocksPlaced(Set.of("LANTERN"));
    assertThat(lanterns.score(new Signal.BlockPlaced("LANTERN"))).isEqualTo(1);
    assertThat(lanterns.score(new Signal.BlockUnplaced("LANTERN"))).isEqualTo(-1);
    assertThat(lanterns.score(new Signal.BlockPlaced("TORCH"))).isZero();
    assertThat(new Metric.CropsHarvested().score(new Signal.CropHarvested("WHEAT"))).isEqualTo(1);
    assertThat(new Metric.CropsHarvested().score(new Signal.CropHarvested("MELON"))).isZero();
    assertThat(new Metric.FishCaught().score(new Signal.FishCaught("SALMON", false))).isEqualTo(1);
    assertThat(new Metric.FishCaught().score(new Signal.FishCaught("SADDLE", true))).isZero();
    assertThat(new Metric.IceFishCaught().score(new Signal.FishCaught("SALMON", true)))
        .isEqualTo(1);
    assertThat(new Metric.IceFishCaught().score(new Signal.FishCaught("SALMON", false))).isZero();
    assertThat(new Metric.IceFishCaught().score(new Signal.FishCaught("SADDLE", true))).isZero();
    assertThat(
            new Metric.ItemsCrafted(Set.of("FIREWORK_ROCKET"))
                .score(new Signal.ItemCrafted("FIREWORK_ROCKET", 3)))
        .isEqualTo(3);
    assertThat(new Metric.MobsKilled(Set.of("ZOMBIE")).score(new Signal.MobKilled("ZOMBIE")))
        .isEqualTo(1);
    assertThat(new Metric.HuntFinds().score(new Signal.HuntFound())).isEqualTo(1);
    var orders = new Metric.QuestsCompleted(Set.of("hearthfeast-bakery-order"));
    assertThat(orders.score(new Signal.QuestCompleted("hearthfeast-bakery-order"))).isEqualTo(1);
    assertThat(orders.score(new Signal.QuestCompleted("second-order"))).isZero();
    assertThat(orders.deliverable()).isEmpty();
    var delivered = new Metric.Delivered(Set.of("PUMPKIN_PIE"));
    assertThat(delivered.score(new Signal.Delivered("PUMPKIN_PIE", 12))).isEqualTo(12);
    assertThat(delivered.deliverable()).containsExactly("PUMPKIN_PIE");
    assertThat(lanterns.deliverable()).isEmpty();
  }

  @Test
  void rewardsRoundTripThroughTheirStoredForm() {
    var rewards =
        List.<Reward>of(
            new Reward.Item("DIAMOND", 2),
            new Reward.Crystals(500),
            new Reward.SpellScroll("blink", 3),
            new Reward.SpellBook("fear"),
            new Reward.Shards(4),
            new Reward.Tokens(5),
            new Reward.Title("vigil_keeper"));

    var encoded = Reward.encodeAll(rewards);

    assertThat(encoded)
        .isEqualTo(
            "item:DIAMOND:2;crystals:500;scroll:blink:3;book:fear;shards:4;tokens:5;title:vigil_keeper");
    assertThat(Reward.decodeAll(encoded)).isEqualTo(rewards);
    assertThatThrownBy(() -> Reward.decode("tokens:-5"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Reward.decode("item:DIAMOND"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Reward.encodeAll(List.of()))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** A generator whose next double is always {@code value}. */
  private static RandomGenerator rolling(double value) {
    return new RandomGenerator() {
      @Override
      public long nextLong() {
        throw new UnsupportedOperationException();
      }

      @Override
      public double nextDouble() {
        return value;
      }
    };
  }
}
