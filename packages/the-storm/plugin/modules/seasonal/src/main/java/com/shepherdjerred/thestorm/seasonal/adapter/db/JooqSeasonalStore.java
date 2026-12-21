package com.shepherdjerred.thestorm.seasonal.adapter.db;

import static com.shepherdjerred.thestorm.seasonal.adapter.db.generated.Tables.SEASONAL_CONTEST_SETTLEMENTS;
import static com.shepherdjerred.thestorm.seasonal.adapter.db.generated.Tables.SEASONAL_DOOR_VISITS;
import static com.shepherdjerred.thestorm.seasonal.adapter.db.generated.Tables.SEASONAL_HUNT_FINDS;
import static com.shepherdjerred.thestorm.seasonal.adapter.db.generated.Tables.SEASONAL_REWARD_CLAIMS;
import static com.shepherdjerred.thestorm.seasonal.adapter.db.generated.Tables.SEASONAL_TALLIES;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.ContestRanking;
import com.shepherdjerred.thestorm.seasonal.domain.DoorRules;
import com.shepherdjerred.thestorm.seasonal.domain.GoalRules;
import com.shepherdjerred.thestorm.seasonal.domain.HuntRules;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;

/** {@link SeasonalStore} on the plugin's SQLite database. */
public final class JooqSeasonalStore implements SeasonalStore {

  private final StormDatabase database;

  public JooqSeasonalStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<DoorRules.Status> visitDoor(DoorVisit visit) {
    var ref = visit.ref();
    var player = visit.player().toString();
    return database.write(dsl -> {
      var visited =
          dsl.select(SEASONAL_DOOR_VISITS.DOOR)
              .from(SEASONAL_DOOR_VISITS)
              .where(doorRows(ref))
              .and(SEASONAL_DOOR_VISITS.PLAYER_ID.eq(player))
              .and(SEASONAL_DOOR_VISITS.PERIOD.eq(visit.period()))
              .fetchSet(SEASONAL_DOOR_VISITS.DOOR);
      var status = DoorRules.claim(visit.schedule(), visited, visit.door());
      if (status == DoorRules.Status.GRANTED) {
        dsl.insertInto(SEASONAL_DOOR_VISITS)
            .set(SEASONAL_DOOR_VISITS.EVENT_ID, ref.eventId())
            .set(SEASONAL_DOOR_VISITS.YEAR, ref.year())
            .set(SEASONAL_DOOR_VISITS.ACTIVITY_ID, ref.activityId())
            .set(SEASONAL_DOOR_VISITS.PLAYER_ID, player)
            .set(SEASONAL_DOOR_VISITS.PERIOD, visit.period())
            .set(SEASONAL_DOOR_VISITS.DOOR, visit.door())
            .set(SEASONAL_DOOR_VISITS.VISITED_AT, visit.at().toEpochMilli())
            .execute();
        claim(
            dsl,
            new Grant(
                ref, visit.player(), ref.doorReward(visit.door(), visit.period()), visit.rewards()),
            visit.at());
      }
      return status;
    });
  }

  @Override
  public CompletableFuture<HuntFind> find(HuntVisit visit) {
    var ref = visit.ref();
    var player = visit.player();
    var at = visit.at();
    var id = player.toString();
    return database.write(dsl -> {
      var inserted =
          dsl.insertInto(SEASONAL_HUNT_FINDS)
              .set(SEASONAL_HUNT_FINDS.EVENT_ID, ref.eventId())
              .set(SEASONAL_HUNT_FINDS.YEAR, ref.year())
              .set(SEASONAL_HUNT_FINDS.ACTIVITY_ID, ref.activityId())
              .set(SEASONAL_HUNT_FINDS.PLAYER_ID, id)
              .set(SEASONAL_HUNT_FINDS.ITEM_ID, visit.itemId())
              .set(SEASONAL_HUNT_FINDS.FOUND_AT, at.toEpochMilli())
              .onConflictDoNothing()
              .execute();
      var finds =
          dsl.fetchCount(
              SEASONAL_HUNT_FINDS, huntRows(ref).and(SEASONAL_HUNT_FINDS.PLAYER_ID.eq(id)));
      if (inserted == 0) {
        return new HuntFind(false, finds, List.of());
      }
      if (visit.completionAt() > 0 && finds == visit.completionAt()) {
        dsl.execute(
            "INSERT INTO seasonal_title_outbox (event_id, year, player_id, earned_at, event_title) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            ref.eventId(),
            ref.year(),
            id,
            at.toEpochMilli(),
            visit.eventTitle());
      }
      var reached = HuntRules.reached(visit.tiers(), finds - 1, finds);
      for (var tier : reached) {
        claim(dsl, new Grant(ref, player, ref.huntTierReward(tier), tier.rewards()), at);
      }
      return new HuntFind(true, finds, reached);
    });
  }

  @Override
  public CompletableFuture<List<TitleAward>> pendingTitles(UUID player) {
    return database.read(dsl ->
        dsl.fetch(
                "SELECT event_id, year, earned_at, event_title FROM seasonal_title_outbox WHERE player_id = ? AND delivered_at IS NULL",
                player.toString())
            .map(row ->
                new TitleAward(
                    row.get(0, String.class),
                    row.get(1, Integer.class),
                    Instant.ofEpochMilli(row.get(2, Long.class)),
                    row.get(3, String.class))));
  }

  @Override
  public CompletableFuture<Void> titleDelivered(UUID player, TitleAward award, Instant at) {
    return database
        .write(dsl ->
            dsl.execute(
                "UPDATE seasonal_title_outbox SET delivered_at = ? WHERE player_id = ? AND event_id = ? AND year = ?",
                at.toEpochMilli(),
                player.toString(),
                award.eventId(),
                award.year()))
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<List<TallyOutcome>> tally(List<TallyBatch> batches, Instant at) {
    var copied = List.copyOf(batches);
    return database.write(dsl -> {
      var outcomes = new ArrayList<TallyOutcome>();
      for (var batch : copied) {
        tallyOne(dsl, batch, at).ifPresent(outcomes::add);
      }
      return List.copyOf(outcomes);
    });
  }

  @Override
  public CompletableFuture<Settlement> settleContest(
      ActivityRef ref, Activity.Contest contest, Instant at) {
    return database.write(dsl -> {
      var first =
          dsl.insertInto(SEASONAL_CONTEST_SETTLEMENTS)
              .set(SEASONAL_CONTEST_SETTLEMENTS.EVENT_ID, ref.eventId())
              .set(SEASONAL_CONTEST_SETTLEMENTS.YEAR, ref.year())
              .set(SEASONAL_CONTEST_SETTLEMENTS.ACTIVITY_ID, ref.activityId())
              .set(SEASONAL_CONTEST_SETTLEMENTS.SETTLED_AT, at.toEpochMilli())
              .onConflictDoNothing()
              .execute();
      if (first == 0) {
        return new Settlement(false, List.of());
      }
      var scores = new HashMap<UUID, Long>();
      dsl.select(SEASONAL_TALLIES.PLAYER_ID, SEASONAL_TALLIES.AMOUNT)
          .from(SEASONAL_TALLIES)
          .where(tallyRows(ref))
          .forEach(row -> scores.put(UUID.fromString(row.value1()), row.value2()));
      var awards = ContestRanking.awards(ContestRanking.rank(scores), contest.prizes());
      for (var award : awards) {
        var standing = award.standing();
        claim(
            dsl,
            new Grant(
                ref,
                standing.player(),
                ref.contestReward(standing.rank()),
                award.prize().rewards()),
            at);
      }
      return new Settlement(true, awards);
    });
  }

  @Override
  public CompletableFuture<List<Claim>> pending(UUID player) {
    var id = player.toString();
    return database.read(dsl ->
        List.copyOf(
            dsl.selectFrom(SEASONAL_REWARD_CLAIMS)
                .where(SEASONAL_REWARD_CLAIMS.PLAYER_ID.eq(id))
                .and(SEASONAL_REWARD_CLAIMS.DELIVERED_AT.isNull())
                .orderBy(SEASONAL_REWARD_CLAIMS.CLAIMED_AT, SEASONAL_REWARD_CLAIMS.REWARD_KEY)
                .fetch()
                .map(row ->
                    new Claim(
                        row.getEventId(),
                        row.getYear(),
                        row.getRewardKey(),
                        Reward.decodeAll(row.getRewards())))));
  }

  @Override
  public CompletableFuture<Boolean> take(UUID player, Claim claim, Instant at) {
    return database.write(dsl ->
        dsl.update(SEASONAL_REWARD_CLAIMS)
                .set(SEASONAL_REWARD_CLAIMS.DELIVERED_AT, at.toEpochMilli())
                .where(claimRow(claim, player.toString()))
                .and(SEASONAL_REWARD_CLAIMS.DELIVERED_AT.isNull())
                .execute()
            == 1);
  }

  @Override
  public CompletableFuture<Void> release(UUID player, List<Claim> claims) {
    var id = player.toString();
    var copied = List.copyOf(claims);
    return database
        .write(dsl -> {
          for (var claim : copied) {
            dsl.update(SEASONAL_REWARD_CLAIMS)
                .setNull(SEASONAL_REWARD_CLAIMS.DELIVERED_AT)
                .where(claimRow(claim, id))
                .execute();
          }
          return true;
        })
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Progress> progress(UUID player, ActivityRef ref) {
    var id = player.toString();
    return database.read(dsl -> {
      var doors = new HashMap<String, Set<Integer>>();
      dsl.select(SEASONAL_DOOR_VISITS.PERIOD, SEASONAL_DOOR_VISITS.DOOR)
          .from(SEASONAL_DOOR_VISITS)
          .where(doorRows(ref))
          .and(SEASONAL_DOOR_VISITS.PLAYER_ID.eq(id))
          .forEach(row ->
              doors.computeIfAbsent(row.value1(), ignored -> new HashSet<>()).add(row.value2()));
      var finds =
          dsl.fetchCount(
              SEASONAL_HUNT_FINDS, huntRows(ref).and(SEASONAL_HUNT_FINDS.PLAYER_ID.eq(id)));
      var mine =
          dsl.select(SEASONAL_TALLIES.AMOUNT)
              .from(SEASONAL_TALLIES)
              .where(tallyRows(ref))
              .and(SEASONAL_TALLIES.PLAYER_ID.eq(id))
              .fetchOptional(SEASONAL_TALLIES.AMOUNT)
              .orElse(0L);
      var rank =
          mine > 0
              ? dsl.fetchCount(
                      SEASONAL_TALLIES, tallyRows(ref).and(SEASONAL_TALLIES.AMOUNT.gt(mine)))
                  + 1
              : 0;
      return new Progress(doors, finds, mine, sum(dsl, ref), rank);
    });
  }

  @Override
  public CompletableFuture<Long> total(ActivityRef ref) {
    return database.read(dsl -> sum(dsl, ref));
  }

  @Override
  public CompletableFuture<Set<String>> finds(UUID player, ActivityRef ref) {
    var id = player.toString();
    return database.read(dsl ->
        Set.copyOf(
            dsl.select(SEASONAL_HUNT_FINDS.ITEM_ID)
                .from(SEASONAL_HUNT_FINDS)
                .where(huntRows(ref))
                .and(SEASONAL_HUNT_FINDS.PLAYER_ID.eq(id))
                .fetch(SEASONAL_HUNT_FINDS.ITEM_ID)));
  }

  @Override
  public CompletableFuture<Set<Integer>> visitedDoors(UUID player, ActivityRef ref, String period) {
    return database.read(dsl -> JooqSeasonalSummaries.visitedDoors(dsl, player, ref, period));
  }

  @Override
  public CompletableFuture<Boolean> isCurrencyExpired(String eventId, int year) {
    return database.read(dsl -> JooqSeasonalSummaries.isCurrencyExpired(dsl, eventId, year));
  }

  @Override
  public CompletableFuture<Void> recordCurrencyExpired(CurrencyExpiration expiration) {
    return database
        .write(dsl -> {
          JooqSeasonalSummaries.recordCurrencyExpired(dsl, expiration);
          return true;
        })
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<ActivitySummary> activitySummary(
      ActivityRef ref, Activity activity, int leaderLimit) {
    return database.read(
        dsl -> JooqSeasonalSummaries.activitySummary(dsl, ref, activity, leaderLimit));
  }

  @Override
  public CompletableFuture<List<Leader>> leaders(ActivityRef ref, Board board, int limit) {
    return database.read(dsl -> JooqSeasonalSummaries.leaders(dsl, ref, board, limit));
  }

  @Override
  public CompletableFuture<Void> reset(UUID player) {
    var id = player.toString();
    return database
        .write(dsl -> {
          dsl.deleteFrom(SEASONAL_DOOR_VISITS)
              .where(SEASONAL_DOOR_VISITS.PLAYER_ID.eq(id))
              .execute();
          dsl.deleteFrom(SEASONAL_HUNT_FINDS).where(SEASONAL_HUNT_FINDS.PLAYER_ID.eq(id)).execute();
          dsl.deleteFrom(SEASONAL_TALLIES).where(SEASONAL_TALLIES.PLAYER_ID.eq(id)).execute();
          dsl.execute("DELETE FROM seasonal_title_outbox WHERE player_id = ?", id);
          dsl.deleteFrom(SEASONAL_REWARD_CLAIMS)
              .where(SEASONAL_REWARD_CLAIMS.PLAYER_ID.eq(id))
              .execute();
          return true;
        })
        .thenAccept(ignored -> {});
  }

  /** Applies one batch; a goal's batch returns how its total moved and who earned rewards. */
  private static Optional<TallyOutcome> tallyOne(DSLContext dsl, TallyBatch batch, Instant at) {
    var ref = batch.ref();
    var before = batch.goal().isPresent() ? sum(dsl, ref) : 0;
    batch
        .deltas()
        .forEach((player, delta) -> {
          long previous =
              dsl.select(SEASONAL_TALLIES.AMOUNT)
                  .from(SEASONAL_TALLIES)
                  .where(tallyRows(ref))
                  .and(SEASONAL_TALLIES.PLAYER_ID.eq(player.toString()))
                  .fetchOptional(SEASONAL_TALLIES.AMOUNT)
                  .orElse(0L);
          add(dsl, ref, Map.entry(player, delta), at);
          if (batch.completionContribution() > 0
              && previous < batch.completionContribution()
              && Math.addExact(previous, delta) >= batch.completionContribution()) {
            dsl.execute(
                "INSERT INTO seasonal_title_outbox (event_id, year, player_id, earned_at, event_title) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                ref.eventId(),
                ref.year(),
                player.toString(),
                at.toEpochMilli(),
                batch.eventTitle());
          }
        });
    return batch
        .goal()
        .map(goal -> {
          var after = sum(dsl, ref);
          var crossed = GoalRules.crossed(goal.tiers(), before, after);
          // Without a new tier only this batch's players can newly qualify.
          var candidates =
              crossed.isEmpty()
                  ? Optional.of(batch.deltas().keySet())
                  : Optional.<Set<UUID>>empty();
          var rewarded = rewardContributors(dsl, new GoalPass(ref, goal, after, candidates), at);
          return new TallyOutcome(ref, before, after, crossed, rewarded);
        });
  }

  /** A goal after a batch: its total and whose claims to check (empty: every contributor). */
  private record GoalPass(
      ActivityRef ref, Activity.Goal goal, long total, Optional<Set<UUID>> candidates) {}

  /** One reward claim to record. */
  private record Grant(ActivityRef ref, UUID player, String key, List<Reward> rewards) {}

  /** Claims every reached tier for eligible contributors among the pass's candidates. */
  private static Set<UUID> rewardContributors(DSLContext dsl, GoalPass pass, Instant at) {
    var ref = pass.ref();
    var goal = pass.goal();
    var candidates = pass.candidates();
    var reached = GoalRules.reached(goal.tiers(), pass.total());
    if (reached.isEmpty()) {
      return Set.of();
    }
    var eligible =
        dsl.select(SEASONAL_TALLIES.PLAYER_ID)
            .from(SEASONAL_TALLIES)
            .where(tallyRows(ref))
            .and(SEASONAL_TALLIES.AMOUNT.ge(goal.minContribution()))
            .fetch(row -> UUID.fromString(row.value1()));
    var rewarded = new HashSet<UUID>();
    for (var player : eligible) {
      if (candidates.isPresent() && !candidates.orElseThrow().contains(player)) {
        continue;
      }
      for (var tier : reached) {
        if (claim(dsl, new Grant(ref, player, ref.goalTierReward(tier), tier.rewards()), at)) {
          rewarded.add(player);
        }
      }
    }
    return rewarded;
  }

  private static void add(
      DSLContext dsl, ActivityRef ref, Map.Entry<UUID, Long> change, Instant at) {
    var id = change.getKey().toString();
    long delta = change.getValue();
    var current =
        dsl.select(SEASONAL_TALLIES.AMOUNT)
            .from(SEASONAL_TALLIES)
            .where(tallyRows(ref))
            .and(SEASONAL_TALLIES.PLAYER_ID.eq(id))
            .fetchOptional(SEASONAL_TALLIES.AMOUNT)
            .orElse(0L);
    var next = Math.max(0, Math.addExact(current, delta));
    dsl.insertInto(SEASONAL_TALLIES)
        .set(SEASONAL_TALLIES.EVENT_ID, ref.eventId())
        .set(SEASONAL_TALLIES.YEAR, ref.year())
        .set(SEASONAL_TALLIES.ACTIVITY_ID, ref.activityId())
        .set(SEASONAL_TALLIES.PLAYER_ID, id)
        .set(SEASONAL_TALLIES.AMOUNT, next)
        .set(SEASONAL_TALLIES.UPDATED_AT, at.toEpochMilli())
        .onConflict(
            SEASONAL_TALLIES.EVENT_ID,
            SEASONAL_TALLIES.YEAR,
            SEASONAL_TALLIES.ACTIVITY_ID,
            SEASONAL_TALLIES.PLAYER_ID)
        .doUpdate()
        .set(SEASONAL_TALLIES.AMOUNT, next)
        .set(SEASONAL_TALLIES.UPDATED_AT, at.toEpochMilli())
        .execute();
  }

  private static long sum(DSLContext dsl, ActivityRef ref) {
    var total =
        dsl.select(DSL.sum(SEASONAL_TALLIES.AMOUNT))
            .from(SEASONAL_TALLIES)
            .where(tallyRows(ref))
            .fetchOne(0, Long.class);
    return total == null ? 0 : total;
  }

  /** Records a claim once; whether this call created it. */
  private static boolean claim(DSLContext dsl, Grant grant, Instant at) {
    return dsl.insertInto(SEASONAL_REWARD_CLAIMS)
            .set(SEASONAL_REWARD_CLAIMS.EVENT_ID, grant.ref().eventId())
            .set(SEASONAL_REWARD_CLAIMS.YEAR, grant.ref().year())
            .set(SEASONAL_REWARD_CLAIMS.PLAYER_ID, grant.player().toString())
            .set(SEASONAL_REWARD_CLAIMS.REWARD_KEY, grant.key())
            .set(SEASONAL_REWARD_CLAIMS.REWARDS, Reward.encodeAll(grant.rewards()))
            .set(SEASONAL_REWARD_CLAIMS.CLAIMED_AT, at.toEpochMilli())
            .onConflictDoNothing()
            .execute()
        == 1;
  }

  private static Condition claimRow(Claim claim, String player) {
    return SEASONAL_REWARD_CLAIMS
        .EVENT_ID
        .eq(claim.eventId())
        .and(SEASONAL_REWARD_CLAIMS.YEAR.eq(claim.year()))
        .and(SEASONAL_REWARD_CLAIMS.PLAYER_ID.eq(player))
        .and(SEASONAL_REWARD_CLAIMS.REWARD_KEY.eq(claim.rewardKey()));
  }

  private static Condition doorRows(ActivityRef ref) {
    return SEASONAL_DOOR_VISITS
        .EVENT_ID
        .eq(ref.eventId())
        .and(SEASONAL_DOOR_VISITS.YEAR.eq(ref.year()))
        .and(SEASONAL_DOOR_VISITS.ACTIVITY_ID.eq(ref.activityId()));
  }

  private static Condition huntRows(ActivityRef ref) {
    return SEASONAL_HUNT_FINDS
        .EVENT_ID
        .eq(ref.eventId())
        .and(SEASONAL_HUNT_FINDS.YEAR.eq(ref.year()))
        .and(SEASONAL_HUNT_FINDS.ACTIVITY_ID.eq(ref.activityId()));
  }

  private static Condition tallyRows(ActivityRef ref) {
    return SEASONAL_TALLIES
        .EVENT_ID
        .eq(ref.eventId())
        .and(SEASONAL_TALLIES.YEAR.eq(ref.year()))
        .and(SEASONAL_TALLIES.ACTIVITY_ID.eq(ref.activityId()));
  }
}
