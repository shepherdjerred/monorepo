package com.shepherdjerred.thestorm.seasonal.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.DoorRules;
import com.shepherdjerred.thestorm.seasonal.domain.DoorSchedule;
import com.shepherdjerred.thestorm.seasonal.domain.GoalTier;
import com.shepherdjerred.thestorm.seasonal.domain.HuntTier;
import com.shepherdjerred.thestorm.seasonal.domain.Metric;
import com.shepherdjerred.thestorm.seasonal.domain.Prize;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqSeasonalStoreTest {

  static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  static final UUID BOB = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  static final UUID CARA = UUID.fromString("00000000-0000-0000-0000-00000000000c");
  static final Instant T0 = Instant.parse("2026-12-24T18:00:00Z");
  static final List<Reward> COOKIES = List.of(new Reward.Item("COOKIE", 4));
  static final List<Reward> CRYSTALS = List.of(new Reward.Crystals(100));

  @TempDir Path directory;
  StormDatabase database;
  JooqSeasonalStore store;

  @BeforeEach
  void open() {
    database = openDatabase();
    store = new JooqSeasonalStore(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  StormDatabase openDatabase() {
    var opened = StormDatabase.open(directory.resolve("t.db"));
    opened.migrate("seasonal", JooqSeasonalStoreTest.class.getClassLoader());
    return opened;
  }

  void restart() {
    database.close();
    database = openDatabase();
    store = new JooqSeasonalStore(database);
  }

  @Test
  void dailyDoorsGrantOncePerDoorAndRespectTheDailyLimit() {
    var ref = new ActivityRef("stormnight", 2026, "trick_or_treat");
    var daily = new DoorSchedule.Daily(2);

    assertThat(door(new Doors(ref, daily), ALICE, 0, "2026-10-28"))
        .isEqualTo(DoorRules.Status.GRANTED);
    assertThat(door(new Doors(ref, daily), ALICE, 0, "2026-10-28"))
        .isEqualTo(DoorRules.Status.ALREADY_VISITED);
    assertThat(door(new Doors(ref, daily), ALICE, 1, "2026-10-28"))
        .isEqualTo(DoorRules.Status.GRANTED);
    assertThat(door(new Doors(ref, daily), ALICE, 2, "2026-10-28"))
        .isEqualTo(DoorRules.Status.DAILY_LIMIT);
    assertThat(door(new Doors(ref, daily), ALICE, 0, "2026-10-29"))
        .isEqualTo(DoorRules.Status.GRANTED);
    assertThat(door(new Doors(ref, daily), BOB, 0, "2026-10-28"))
        .isEqualTo(DoorRules.Status.GRANTED);

    var pending = store.pending(ALICE).join();
    assertThat(pending)
        .extracting(SeasonalStore.Claim::rewardKey)
        .containsExactlyInAnyOrder(
            "doors/trick_or_treat/0/2026-10-28",
            "doors/trick_or_treat/1/2026-10-28",
            "doors/trick_or_treat/0/2026-10-29");
    assertThat(pending.getFirst().rewards()).isEqualTo(COOKIES);
  }

  @Test
  void adventDoorsOpenOncePerOccurrence() {
    var advent = new DoorSchedule.Advent();
    var thisYear = new ActivityRef("winter_vigil", 2026, "advent");

    assertThat(door(new Doors(thisYear, advent), ALICE, 0, DoorRules.WHOLE_EVENT))
        .isEqualTo(DoorRules.Status.GRANTED);
    restart();
    assertThat(door(new Doors(thisYear, advent), ALICE, 0, DoorRules.WHOLE_EVENT))
        .isEqualTo(DoorRules.Status.ALREADY_VISITED);
    assertThat(door(new Doors(thisYear, advent), ALICE, 1, DoorRules.WHOLE_EVENT))
        .isEqualTo(DoorRules.Status.GRANTED);
    var nextYear = new ActivityRef("winter_vigil", 2027, "advent");
    assertThat(door(new Doors(nextYear, advent), ALICE, 0, DoorRules.WHOLE_EVENT))
        .isEqualTo(DoorRules.Status.GRANTED);
    var progress = store.progress(ALICE, thisYear).join();
    assertThat(progress.doors()).containsEntry(DoorRules.WHOLE_EVENT, Set.of(0, 1));
  }

  @Test
  void huntFindsCountOnceAndPayEachTierOnce() {
    var ref = new ActivityRef("winter_vigil", 2026, "presents");
    var tiers = List.of(new HuntTier(2, COOKIES), new HuntTier(3, CRYSTALS));

    var first =
        store
            .find(new SeasonalStore.HuntVisit(ref, ALICE, "p1", tiers, T0, 0, ref.eventId()))
            .join();
    var repeat =
        store
            .find(new SeasonalStore.HuntVisit(ref, ALICE, "p1", tiers, T0, 0, ref.eventId()))
            .join();
    var second =
        store
            .find(new SeasonalStore.HuntVisit(ref, ALICE, "p2", tiers, T0, 0, ref.eventId()))
            .join();
    var third =
        store
            .find(new SeasonalStore.HuntVisit(ref, ALICE, "p3", tiers, T0, 0, ref.eventId()))
            .join();

    assertThat(first).isEqualTo(new SeasonalStore.HuntFind(true, 1, List.of()));
    assertThat(repeat).isEqualTo(new SeasonalStore.HuntFind(false, 1, List.of()));
    assertThat(second.reached()).extracting(HuntTier::finds).containsExactly(2);
    assertThat(third.reached()).extracting(HuntTier::finds).containsExactly(3);
    assertThat(store.finds(ALICE, ref).join()).containsExactlyInAnyOrder("p1", "p2", "p3");
    assertThat(
            store
                .find(new SeasonalStore.HuntVisit(ref, BOB, "p1", tiers, T0, 0, ref.eventId()))
                .join()
                .finds())
        .isEqualTo(1);
    assertThat(store.leaders(ref, SeasonalStore.Board.FINDS, 10).join())
        .containsExactly(new SeasonalStore.Leader(ALICE, 3), new SeasonalStore.Leader(BOB, 1));
    assertThat(store.pending(ALICE).join())
        .extracting(SeasonalStore.Claim::rewardKey)
        .containsExactly("hunt/presents/2", "hunt/presents/3");
  }

  @Test
  void completionCreatesOneDurableYearSpecificTitleAward() {
    var ref = new ActivityRef("winter_vigil", 2026, "presents");
    store
        .find(new SeasonalStore.HuntVisit(ref, ALICE, "one", List.of(), T0, 2, ref.eventId()))
        .join();
    assertThat(store.pendingTitles(ALICE).join()).isEmpty();
    store
        .find(new SeasonalStore.HuntVisit(ref, ALICE, "two", List.of(), T0, 2, ref.eventId()))
        .join();
    var award = new SeasonalStore.TitleAward("winter_vigil", 2026, T0);
    assertThat(store.pendingTitles(ALICE).join()).containsExactly(award);
    store
        .find(new SeasonalStore.HuntVisit(ref, ALICE, "two", List.of(), T0, 2, ref.eventId()))
        .join();
    assertThat(store.pendingTitles(ALICE).join()).containsExactly(award);
    store.titleDelivered(ALICE, award, T0).join();
    assertThat(store.pendingTitles(ALICE).join()).isEmpty();
    var next = new ActivityRef("winter_vigil", 2027, "presents");
    store
        .find(new SeasonalStore.HuntVisit(next, ALICE, "one", List.of(), T0, 1, next.eventId()))
        .join();
    assertThat(store.pendingTitles(ALICE).join())
        .containsExactly(new SeasonalStore.TitleAward("winter_vigil", 2027, T0));
    store.reset(ALICE).join();
    assertThat(store.pendingTitles(ALICE).join()).isEmpty();
  }

  @Test
  void goalContributionCompletionIsRecordedOnlyOnCrossing() {
    var ref = new ActivityRef("winter_vigil", 2026, "light");
    var goal =
        new Activity.Goal(
            "light",
            "Light",
            "Place lanterns, candles or campfires",
            new Metric.BlocksPlaced(Set.of("LANTERN")),
            1,
            List.of(new GoalTier(20, COOKIES)));
    store
        .tally(
            List.of(
                new SeasonalStore.TallyBatch(
                    ref, Map.of(ALICE, 4L), Optional.of(goal), 5, "Winter Vigil")),
            T0)
        .join();
    assertThat(store.pendingTitles(ALICE).join()).isEmpty();
    store
        .tally(
            List.of(
                new SeasonalStore.TallyBatch(
                    ref, Map.of(ALICE, 1L), Optional.of(goal), 5, "Winter Vigil")),
            T0)
        .join();
    assertThat(store.pendingTitles(ALICE).join())
        .containsExactly(new SeasonalStore.TitleAward("winter_vigil", 2026, T0, "Winter Vigil"));
  }

  @Test
  void goalTiersRewardEveryEligibleContributorOnce() {
    var ref = new ActivityRef("winter_vigil", 2026, "light");
    var goal =
        new Activity.Goal(
            "light",
            "Light the Vigil",
            "Place lanterns, candles or campfires",
            new Metric.BlocksPlaced(Set.of("LANTERN")),
            5,
            List.of(new GoalTier(20, COOKIES), new GoalTier(40, CRYSTALS)));

    var first = tally(ref, goal, Map.of(ALICE, 12L, BOB, 3L));
    assertThat(first.before()).isZero();
    assertThat(first.after()).isEqualTo(15);
    assertThat(first.crossed()).isEmpty();

    var crossing = tally(ref, goal, Map.of(CARA, 6L));
    assertThat(crossing.after()).isEqualTo(21);
    assertThat(crossing.crossed()).extracting(GoalTier::at).containsExactly(20L);
    // Bob gave 3, below the minimum of 5.
    assertThat(crossing.rewarded()).containsExactlyInAnyOrder(ALICE, CARA);

    // Bob reaches the minimum later and earns the tier already reached.
    var late = tally(ref, goal, Map.of(BOB, 2L));
    assertThat(late.crossed()).isEmpty();
    assertThat(late.rewarded()).containsExactly(BOB);
    assertThat(tally(ref, goal, Map.of(BOB, 1L)).rewarded()).isEmpty();

    assertThat(store.pending(ALICE).join())
        .extracting(SeasonalStore.Claim::rewardKey)
        .containsExactly("goal/light/20");
    assertThat(store.total(ref).join()).isEqualTo(24);
    var progress = store.progress(CARA, ref).join();
    assertThat(progress.tally()).isEqualTo(6);
    assertThat(progress.total()).isEqualTo(24);
    assertThat(progress.rank()).isEqualTo(2);
  }

  @Test
  void undoneContributionsNeverGoBelowZero() {
    var ref = new ActivityRef("winter_vigil", 2026, "light");
    var goal =
        new Activity.Goal(
            "light",
            "Light",
            "Place lanterns, candles or campfires",
            new Metric.BlocksPlaced(Set.of("LANTERN")),
            1,
            List.of(new GoalTier(5, COOKIES)));

    tally(ref, goal, Map.of(ALICE, 2L));
    tally(ref, goal, Map.of(ALICE, -5L));

    assertThat(store.total(ref).join()).isZero();
  }

  @Test
  void contestsSettleOnceWithSharedRanks() {
    var ref = new ActivityRef("deep_freeze", 2027, "ice_fishing");
    var contest =
        new Activity.Contest(
            "ice_fishing",
            "Ice Fishing",
            new Metric.FishCaught(),
            List.of(new Prize(1, 1, CRYSTALS), new Prize(2, 2, COOKIES)));
    store
        .tally(
            List.of(
                new SeasonalStore.TallyBatch(
                    ref, Map.of(ALICE, 9L, BOB, 9L, CARA, 4L), Optional.empty())),
            T0)
        .join();

    var settled = store.settleContest(ref, contest, T0).join();
    var again = store.settleContest(ref, contest, T0).join();

    assertThat(settled.settledNow()).isTrue();
    assertThat(settled.awards())
        .extracting(award -> award.standing().player(), award -> award.standing().rank())
        .containsExactly(tuple(ALICE, 1), tuple(BOB, 1));
    assertThat(again.settledNow()).isFalse();
    assertThat(store.pending(BOB).join())
        .extracting(SeasonalStore.Claim::rewardKey)
        .containsExactly("contest/ice_fishing/1");
    assertThat(store.pending(CARA).join()).isEmpty();
  }

  @Test
  void pendingClaimsAreTakenOnceAndCanBeReturned() {
    var ref = new ActivityRef("stormnight", 2026, "trick_or_treat");
    door(new Doors(ref, new DoorSchedule.Daily(1)), ALICE, 0, "2026-10-28");

    var pending = store.pending(ALICE).join();
    assertThat(pending).hasSize(1);
    assertThat(store.pending(ALICE).join()).isEqualTo(pending);
    var claim = pending.getFirst();
    var first = store.take(ALICE, claim, T0);
    var second = store.take(ALICE, claim, T0);
    assertThat(first.join()).isTrue();
    assertThat(second.join()).isFalse();
    assertThat(store.pending(ALICE).join()).isEmpty();

    store.release(ALICE, pending).join();
    restart();
    assertThat(store.pending(ALICE).join()).isEqualTo(pending);
  }

  @Test
  void resetForgetsOnlyThatPlayer() {
    var doors = new ActivityRef("stormnight", 2026, "trick_or_treat");
    var hunt = new ActivityRef("stormnight", 2026, "jack_o_lanterns");
    door(new Doors(doors, new DoorSchedule.Daily(1)), ALICE, 0, "2026-10-28");
    door(new Doors(doors, new DoorSchedule.Daily(1)), BOB, 0, "2026-10-28");
    store
        .find(
            new SeasonalStore.HuntVisit(
                hunt, ALICE, "l1", List.of(new HuntTier(1, COOKIES)), T0, 0, hunt.eventId()))
        .join();

    store.reset(ALICE).join();

    assertThat(store.progress(ALICE, doors).join().doors()).isEmpty();
    assertThat(store.finds(ALICE, hunt).join()).isEmpty();
    assertThat(store.pending(ALICE).join()).isEmpty();
    assertThat(store.pending(BOB).join()).hasSize(1);
  }

  /** One doors activity in one occurrence. */
  private record Doors(ActivityRef ref, DoorSchedule schedule) {}

  private DoorRules.Status door(Doors doors, UUID player, int door, String period) {
    return store
        .visitDoor(
            new SeasonalStore.DoorVisit(
                doors.ref(), player, doors.schedule(), door, period, COOKIES, T0))
        .join();
  }

  private SeasonalStore.TallyOutcome tally(
      ActivityRef ref, Activity.Goal goal, Map<UUID, Long> deltas) {
    var outcomes =
        store
            .tally(List.of(new SeasonalStore.TallyBatch(ref, deltas, Optional.of(goal))), T0)
            .join();
    assertThat(outcomes).hasSize(1);
    return outcomes.getFirst();
  }
}
