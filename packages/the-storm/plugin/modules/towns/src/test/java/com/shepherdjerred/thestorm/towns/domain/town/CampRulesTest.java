package com.shepherdjerred.thestorm.towns.domain.town;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.FOUNDED;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Camp clocks, the house-start signal, and chartering a camp as a town. */
final class CampRulesTest {

  private static final List<CampPolicy.Protection> STEPS =
      List.of(
          new CampPolicy.Protection(0, 7),
          new CampPolicy.Protection(3, 14),
          new CampPolicy.Protection(7, 30),
          new CampPolicy.Protection(14, 60),
          new CampPolicy.Protection(30, 90));
  private static final CampPolicy POLICY = new CampPolicy(16, 8, STEPS, 2, 24, 5);
  private static final UUID CAMP = UUID.fromString("00000000-0000-4000-8000-0000000000c1");
  private static final ChunkPos CHUNK = new ChunkPos("world", 3, 4);

  @Test
  void anOnlineMemberRefreshesTheClock() {
    var camp = Town.camp(CAMP, "Camp", FOUNDED, OWNER);

    assertThat(CampClock.decide(camp, FOUNDED.plusSeconds(1), true, POLICY))
        .isEqualTo(CampClock.Action.REFRESH);
  }

  @Test
  void theWarningWindowFiresOnceAtTheBaseStep() {
    var camp = Town.camp(CAMP, "Camp", FOUNDED, OWNER);
    var inside = FOUNDED.plus(Duration.ofDays(5));

    assertThat(CampClock.decide(camp, inside.minusSeconds(1), false, POLICY))
        .isEqualTo(CampClock.Action.NONE);
    assertThat(CampClock.decide(camp, inside, false, POLICY)).isEqualTo(CampClock.Action.WARN);
    assertThat(CampClock.decide(camp.warned(), inside, false, POLICY))
        .isEqualTo(CampClock.Action.NONE);
  }

  @Test
  void aNewCampLapsesSevenDaysAfterItsLastVisit() {
    var camp = Town.camp(CAMP, "Camp", FOUNDED, OWNER);
    var lapse = FOUNDED.plus(Duration.ofDays(7));

    assertThat(CampClock.lapsesAt(camp, POLICY)).isEqualTo(lapse);
    assertThat(CampClock.decide(camp.warned(), lapse.minusSeconds(1), false, POLICY))
        .isEqualTo(CampClock.Action.NONE);
    assertThat(CampClock.decide(camp, lapse, false, POLICY)).isEqualTo(CampClock.Action.LAPSE);
  }

  @Test
  void aCampActiveOnThirtyDaysIsKeptNinetyDays() {
    var camp = activeOn(30);
    var last = camp.lastActive().orElseThrow();

    assertThat(camp.activeDays()).isEqualTo(30);
    assertThat(CampClock.lapsesAt(camp, POLICY)).isEqualTo(last.plus(Duration.ofDays(90)));
    assertThat(CampClock.decide(camp, last.plus(Duration.ofDays(60)), false, POLICY))
        .isEqualTo(CampClock.Action.NONE);
    assertThat(CampClock.decide(camp, last.plus(Duration.ofDays(88)), false, POLICY))
        .isEqualTo(CampClock.Action.WARN);
    assertThat(CampClock.decide(camp, last.plus(Duration.ofDays(90)), false, POLICY))
        .isEqualTo(CampClock.Action.LAPSE);
  }

  @Test
  void eachStepStartsAtItsActiveDays() {
    assertThat(POLICY.idleFor(0)).isEqualTo(Duration.ofDays(7));
    assertThat(POLICY.idleFor(1)).isEqualTo(Duration.ofDays(7));
    assertThat(POLICY.idleFor(2)).isEqualTo(Duration.ofDays(7));
    assertThat(POLICY.idleFor(3)).isEqualTo(Duration.ofDays(14));
    assertThat(POLICY.idleFor(6)).isEqualTo(Duration.ofDays(14));
    assertThat(POLICY.idleFor(7)).isEqualTo(Duration.ofDays(30));
    assertThat(POLICY.idleFor(13)).isEqualTo(Duration.ofDays(30));
    assertThat(POLICY.idleFor(14)).isEqualTo(Duration.ofDays(60));
    assertThat(POLICY.idleFor(29)).isEqualTo(Duration.ofDays(60));
    assertThat(POLICY.idleFor(30)).isEqualTo(Duration.ofDays(90));
    assertThat(POLICY.idleFor(1000)).isEqualTo(Duration.ofDays(90));
  }

  @Test
  void theNextStepIsTheFirstNotYetReached() {
    assertThat(POLICY.nextTier(1)).contains(new CampPolicy.Protection(3, 14));
    assertThat(POLICY.nextTier(3)).contains(new CampPolicy.Protection(7, 30));
    assertThat(POLICY.nextTier(29)).contains(new CampPolicy.Protection(30, 90));
    assertThat(POLICY.nextTier(30)).isEmpty();
  }

  @Test
  void aNewCampHasBeenActiveOnItsFoundingDay() {
    assertThat(Town.camp(CAMP, "Camp", FOUNDED, OWNER).activeDays()).isEqualTo(1);
  }

  @Test
  void severalVisitsOnOneDayCountOnce() {
    var camp = Town.camp(CAMP, "Camp", FOUNDED, OWNER);

    var visited =
        camp.seen(FOUNDED.plus(Duration.ofHours(1)))
            .seen(FOUNDED.plus(Duration.ofHours(12)))
            .seen(FOUNDED.plus(Duration.ofHours(24)).minusSeconds(1));

    assertThat(visited.activeDays()).isEqualTo(1);
    assertThat(visited.lastActive()).contains(FOUNDED.plus(Duration.ofHours(24)).minusSeconds(1));
  }

  @Test
  void crossingUtcMidnightCountsOneNewDay() {
    var lateEvening = Instant.parse("2026-09-01T23:59:00Z");
    var camp = Town.camp(CAMP, "Camp", lateEvening, OWNER);

    var afterMidnight = camp.seen(Instant.parse("2026-09-02T00:00:00Z"));
    var laterThatDay = afterMidnight.seen(Instant.parse("2026-09-02T23:59:59Z"));

    assertThat(afterMidnight.activeDays()).isEqualTo(2);
    assertThat(laterThatDay.activeDays()).isEqualTo(2);
    assertThat(camp.seenOnDayOf(Instant.parse("2026-09-01T00:00:00Z"))).isTrue();
    assertThat(camp.seenOnDayOf(Instant.parse("2026-09-02T00:00:00Z"))).isFalse();
  }

  @Test
  void aSkippedDayAddsOnlyTheDayOfTheVisit() {
    var camp = Town.camp(CAMP, "Camp", FOUNDED, OWNER);

    assertThat(camp.seen(FOUNDED.plus(Duration.ofDays(5))).activeDays()).isEqualTo(2);
  }

  @Test
  void aNewActiveDayClearsTheWarningAndLiftsTheStep() {
    var camp = activeOn(2).warned();
    var last = camp.lastActive().orElseThrow();

    var seen = camp.seen(last.plus(Duration.ofDays(1)));

    assertThat(seen.expiryWarned()).isFalse();
    assertThat(seen.activeDays()).isEqualTo(3);
    assertThat(POLICY.idleFor(seen.activeDays())).isEqualTo(Duration.ofDays(14));
  }

  @Test
  void campsAndTownsCheckTheirActiveDays() {
    assertThatThrownBy(() ->
            new Town(
                CAMP,
                "Camp",
                FOUNDED,
                java.util.Map.of(OWNER, TownRole.OWNER),
                0,
                TownKind.CAMP,
                Optional.of(FOUNDED),
                0,
                false,
                false,
                true,
                StaffGrants.NONE))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            new Town(
                CAMP,
                "Aegis",
                FOUNDED,
                java.util.Map.of(OWNER, TownRole.OWNER),
                0,
                TownKind.TOWN,
                Optional.empty(),
                1,
                false,
                false,
                true,
                StaffGrants.NONE))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void theProtectionTableMustStartAtZeroAndRise() {
    assertThatThrownBy(() -> policy(List.of(), 2)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> policy(List.of(new CampPolicy.Protection(1, 7)), 2))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            policy(List.of(new CampPolicy.Protection(0, 7), new CampPolicy.Protection(0, 14)), 2))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            policy(List.of(new CampPolicy.Protection(0, 7), new CampPolicy.Protection(3, 7)), 2))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            policy(List.of(new CampPolicy.Protection(0, 14), new CampPolicy.Protection(3, 7)), 2))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new CampPolicy.Protection(-1, 7))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new CampPolicy.Protection(0, 0))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void theWarningMustFitInsideTheFirstStep() {
    assertThat(policy(STEPS, 0).warn()).isEqualTo(Duration.ZERO);
    assertThat(policy(STEPS, 6).warn()).isEqualTo(Duration.ofDays(6));
    assertThatThrownBy(() -> policy(STEPS, 7)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> policy(STEPS, -1)).isInstanceOf(IllegalArgumentException.class);
  }

  private static CampPolicy policy(List<CampPolicy.Protection> steps, int warnDays) {
    return new CampPolicy(16, 8, steps, warnDays, 24, 5);
  }

  /** A camp founded at {@code FOUNDED} and visited once a day until active on {@code days}. */
  private static Town activeOn(int days) {
    var camp = Town.camp(CAMP, "Camp", FOUNDED, OWNER);
    for (var day = 1; day < days; day++) {
      camp = camp.seen(FOUNDED.plus(Duration.ofDays(day)));
    }
    return camp;
  }

  @Test
  void aBedOrAChestAndDoorStartsAHouseImmediately() {
    assertThat(
            HouseStart.ready(
                CHUNK,
                new HouseStart.Placements(true, false, false, 0, Optional.empty()),
                FOUNDED,
                POLICY))
        .contains(CHUNK);
    assertThat(
            HouseStart.ready(
                CHUNK,
                new HouseStart.Placements(false, true, true, 0, Optional.empty()),
                FOUNDED,
                POLICY))
        .contains(CHUNK);
    assertThat(
            HouseStart.ready(
                CHUNK,
                new HouseStart.Placements(false, true, false, 0, Optional.empty()),
                FOUNDED,
                POLICY))
        .isEmpty();
  }

  @Test
  void solidBlocksCountOnlyAfterTheStay() {
    var early = FOUNDED.plus(POLICY.settleStay()).minusSeconds(1);
    var ready = FOUNDED.plus(POLICY.settleStay());

    assertThat(
            HouseStart.ready(
                CHUNK,
                new HouseStart.Placements(false, false, false, 24, Optional.of(FOUNDED)),
                early,
                POLICY))
        .isEmpty();
    assertThat(
            HouseStart.ready(
                CHUNK,
                new HouseStart.Placements(false, false, false, 24, Optional.of(FOUNDED)),
                ready,
                POLICY))
        .contains(CHUNK);
    assertThat(
            HouseStart.ready(
                CHUNK,
                new HouseStart.Placements(false, false, false, 23, Optional.of(FOUNDED)),
                ready,
                POLICY))
        .isEmpty();
  }

  @Test
  void charteringKeepsTheMembersAndDropsTheClock() {
    var camp = activeOn(9).withMember(MEMBER, TownRole.MEMBER);
    var directory =
        new TownDirectory() {
          @Override
          public Optional<Town> townOf(UUID player) {
            return camp.roleOf(player).map(role -> camp);
          }

          @Override
          public Optional<Town> named(String name) {
            return Optional.empty();
          }
        };

    var chartered = TownRules.charter(OWNER, "Aegis", 1, directory);

    if (!(chartered instanceof Result.Ok<Town, ?>(var town))) {
      throw new AssertionError(chartered);
    }
    assertThat(town.isCamp()).isFalse();
    assertThat(town.name()).isEqualTo("Aegis");
    assertThat(town.members()).containsEntry(MEMBER, TownRole.MEMBER);
    assertThat(town.lastActive()).isEmpty();
    assertThat(town.activeDays()).isZero();
    assertThat(camp.chartered("Aegis", 1).activeDays()).isZero();
    assertThat(town.governorLevel()).isEqualTo(1);
  }

  @Test
  void charteringWithoutGovernorIIsRefused() {
    var camp = Town.camp(CAMP, "Camp", FOUNDED, OWNER);
    TownDirectory directory =
        new TownDirectory() {
          @Override
          public Optional<Town> townOf(UUID player) {
            return player.equals(OWNER) ? Optional.of(camp) : Optional.empty();
          }

          @Override
          public Optional<Town> named(String name) {
            return Optional.empty();
          }
        };

    assertThat(TownRules.charter(OWNER, "Aegis", 0, directory))
        .isEqualTo(Result.err(java.util.List.of(new TownProblem.NeedsGovernor())));
  }
}
