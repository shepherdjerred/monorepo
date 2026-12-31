package com.shepherdjerred.thestorm.seasonal.app;

import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.ContestRanking;
import com.shepherdjerred.thestorm.seasonal.domain.DoorRules;
import com.shepherdjerred.thestorm.seasonal.domain.DoorSchedule;
import com.shepherdjerred.thestorm.seasonal.domain.GoalTier;
import com.shepherdjerred.thestorm.seasonal.domain.HuntTier;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Seasonal progress and reward claims. Every decision that could grant twice (a door visit, a hunt
 * find, a goal tier, a contest result) is made and recorded in one write transaction, and each
 * reward is recorded as a claim keyed by event, year, player and reward key, so a repeat is a
 * no-op. Claims stay pending while durable rewards settle. {@link #take} hands over one claim once
 * for the physical delivery. Futures complete off the main thread.
 */
public interface SeasonalStore {

  /** Records a door visit when the rules allow it, with its reward as a pending claim. */
  CompletableFuture<DoorRules.Status> visitDoor(DoorVisit visit);

  /** Records a hunt find; tiers it completes become pending claims. */
  CompletableFuture<HuntFind> find(HuntVisit visit);

  CompletableFuture<List<TitleAward>> pendingTitles(UUID player);

  CompletableFuture<Void> titleDelivered(UUID player, TitleAward award, Instant at);

  /**
   * Adds tallies for goals and contests. For a goal, every contributor at or above its minimum gets
   * a pending claim for every tier the total has reached.
   */
  CompletableFuture<List<TallyOutcome>> tally(List<TallyBatch> batches, Instant at);

  /** Ranks a finished contest and records its prizes, once; later calls return not-settled-now. */
  CompletableFuture<Settlement> settleContest(
      ActivityRef ref, Activity.Contest contest, Instant at);

  /** Reads the player's undelivered claims without reserving them. */
  CompletableFuture<List<Claim>> pending(UUID player);

  /** Marks this claim delivered if it is still pending and reports whether this caller won. */
  CompletableFuture<Boolean> take(UUID player, Claim claim, Instant at);

  /** Returns claims {@link #take} handed over that could not be delivered after all. */
  CompletableFuture<Void> release(UUID player, List<Claim> claims);

  /** The player's progress in one activity. */
  CompletableFuture<Progress> progress(UUID player, ActivityRef ref);

  /** The goal's server-wide total. */
  CompletableFuture<Long> total(ActivityRef ref);

  /** The collectibles the player found in a hunt. */
  CompletableFuture<Set<String>> finds(UUID player, ActivityRef ref);

  /** The door indices a player already visited in {@code period}. */
  CompletableFuture<Set<Integer>> visitedDoors(UUID player, ActivityRef ref, String period);

  /** Whether unspent currency for {@code eventId}/{@code year} has already been swept. */
  CompletableFuture<Boolean> isCurrencyExpired(String eventId, int year);

  /** Marks unspent currency for an event occurrence as swept. */
  CompletableFuture<Void> recordCurrencyExpired(CurrencyExpiration expiration);

  /** Aggregate totals and top standings for an activity, for {@code stats} export. */
  CompletableFuture<ActivitySummary> activitySummary(
      ActivityRef ref, Activity activity, int leaderLimit);

  /**
   * Every occurrence some player took part in, by event and year. Contests no one entered don't
   * count.
   */
  CompletableFuture<List<Played>> played();

  /** The best players by finds (hunts) or tally (goals and contests). */
  CompletableFuture<List<Leader>> leaders(ActivityRef ref, Board board, int limit);

  /** Deletes the player's seasonal rows for an account reset. */
  CompletableFuture<Void> reset(UUID player);

  /** A door click to record, with the reward it pays if granted. */
  record DoorVisit(
      ActivityRef ref,
      UUID player,
      DoorSchedule schedule,
      int door,
      String period,
      List<Reward> rewards,
      Instant at) {
    public DoorVisit {
      rewards = List.copyOf(rewards);
    }
  }

  /** A click on a hunt collectible, with the hunt's tiers. */
  record HuntVisit(
      ActivityRef ref,
      UUID player,
      String itemId,
      List<HuntTier> tiers,
      Instant at,
      int completionAt,
      String eventTitle) {
    public HuntVisit {
      tiers = List.copyOf(tiers);
    }
  }

  record TitleAward(String eventId, int year, Instant earnedAt, String eventTitle) {
    public TitleAward(String eventId, int year, Instant earnedAt) {
      this(eventId, year, earnedAt, eventId);
    }
  }

  /** A hunt find: whether it was new, the player's total and the tiers it completed. */
  record HuntFind(boolean fresh, int finds, List<HuntTier> reached) {
    public HuntFind {
      reached = List.copyOf(reached);
    }
  }

  /**
   * Per-player tally changes for one activity. {@code goal} is set for a community goal, and empty
   * for a contest, which only keeps scores until it is settled.
   */
  record TallyBatch(
      ActivityRef ref,
      Map<UUID, Long> deltas,
      Optional<Activity.Goal> goal,
      long completionContribution,
      String eventTitle) {
    public TallyBatch(ActivityRef ref, Map<UUID, Long> deltas, Optional<Activity.Goal> goal) {
      this(ref, deltas, goal, 0, ref.eventId());
    }

    public TallyBatch {
      deltas = Map.copyOf(deltas);
    }
  }

  /** A goal's total before and after a batch, the tiers it crossed and who earned new claims. */
  record TallyOutcome(
      ActivityRef ref, long before, long after, List<GoalTier> crossed, Set<UUID> rewarded) {
    public TallyOutcome {
      crossed = List.copyOf(crossed);
      rewarded = Set.copyOf(rewarded);
    }
  }

  /** The prizes a settlement recorded, or {@code settledNow} false when it was already settled. */
  record Settlement(boolean settledNow, List<ContestRanking.Award> awards) {
    public Settlement {
      awards = List.copyOf(awards);
    }
  }

  /** An undelivered reward. */
  record Claim(String eventId, int year, String rewardKey, List<Reward> rewards) {
    public Claim {
      rewards = List.copyOf(rewards);
    }
  }

  /**
   * One player's standing in one activity: doors visited per period, collectibles found, their
   * tally, the activity's server-wide tally and their rank by tally (0 when unranked).
   */
  record Progress(Map<String, Set<Integer>> doors, int finds, long tally, long total, int rank) {
    public Progress {
      doors = Map.copyOf(doors);
    }
  }

  /** An occurrence, by the year it starts in, and how many players took part in any of it. */
  record Played(String eventId, int year, int participants) {}

  /** What a leaderboard ranks by. */
  enum Board {
    FINDS,
    TALLY
  }

  /** One leaderboard row. */
  record Leader(UUID player, long value) {}

  /** Aggregate stats for one seasonal activity. */
  record ActivitySummary(long total, int participants, List<Leader> leaders) {
    public ActivitySummary {
      leaders = List.copyOf(leaders);
    }
  }

  /** Swept counts for a seasonal currency expiration pass. */
  record SweepStats(int playersSwept, long totalExpired) {}

  /** Audit record for one post-event currency expiration sweep. */
  record CurrencyExpiration(String eventId, int year, SweepStats stats, Instant at) {
    public int playersSwept() {
      return stats.playersSwept();
    }

    public long totalExpired() {
      return stats.totalExpired();
    }
  }
}
