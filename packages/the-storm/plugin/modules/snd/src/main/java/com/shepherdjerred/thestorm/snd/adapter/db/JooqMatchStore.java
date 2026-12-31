package com.shepherdjerred.thestorm.snd.adapter.db;

import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH_PLAYER;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.snd.adapter.db.generated.tables.records.SndMatchPlayerRecord;
import com.shepherdjerred.thestorm.snd.app.RecordingSummary;
import com.shepherdjerred.thestorm.snd.app.store.MatchStats;
import com.shepherdjerred.thestorm.snd.app.store.MatchStore;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** {@link MatchStore} over {@code snd_match} and {@code snd_match_player}. */
public final class JooqMatchStore implements MatchStore {

  private final StormDatabase database;

  public JooqMatchStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Void> record(
      MatchRow match, List<PlayerRow> players, Optional<MatchStats> stats) {
    for (var player : players) {
      if (!player.matchId().equals(match.matchId())) {
        throw new IllegalArgumentException(player.player() + " belongs to another match");
      }
    }
    return Writes.done(
        database.write(dsl -> {
          dsl.insertInto(SND_MATCH)
              .set(SND_MATCH.ID, match.matchId().toString())
              .set(SND_MATCH.MAP, match.mapId())
              .set(SND_MATCH.STARTED_AT, match.startedAt().toEpochMilli())
              .set(SND_MATCH.ENDED_AT, match.endedAt().toEpochMilli())
              .set(SND_MATCH.WINNER, match.winner().map(TeamColor::name).orElse(null))
              .set(SND_MATCH.HUMANS, match.humans())
              .set(SND_MATCH.BOTS, match.bots())
              .set(SND_MATCH.RECORDING_BYTES, 0L)
              .set(SND_MATCH.DROPPED_FRAMES, 0)
              .execute();
          for (var player : players) {
            dsl.insertInto(SND_MATCH_PLAYER)
                .set(SND_MATCH_PLAYER.MATCH_ID, match.matchId().toString())
                .set(SND_MATCH_PLAYER.PLAYER, player.player().toString())
                .set(SND_MATCH_PLAYER.TEAM, player.team().name())
                .set(SND_MATCH_PLAYER.KIT, player.kit())
                .set(SND_MATCH_PLAYER.KILLS, player.kills())
                .set(SND_MATCH_PLAYER.DEATHS, player.deaths())
                .set(SND_MATCH_PLAYER.RESULT, player.outcome().name())
                .set(SND_MATCH_PLAYER.CURRENCY, player.currency().key())
                .set(SND_MATCH_PLAYER.CREDITS_OWED, player.creditsOwed())
                .set(SND_MATCH_PLAYER.PAYOUT_STATUS, player.status().name())
                .set(SND_MATCH_PLAYER.CREDITS_PAID, player.creditsPaid())
                .execute();
          }
          stats.ifPresent(played -> StatsWrites.write(dsl, match, played));
          return true;
        }));
  }

  @Override
  public CompletableFuture<Void> recordingFinished(UUID matchId, RecordingSummary summary) {
    return Writes.done(
        database.write(dsl ->
            dsl.update(SND_MATCH)
                .set(SND_MATCH.RECORDING_FILE, summary.file().orElse(null))
                .set(SND_MATCH.RECORDING_BYTES, summary.bytes())
                .set(SND_MATCH.DROPPED_FRAMES, summary.droppedFrames())
                .where(SND_MATCH.ID.eq(matchId.toString()))
                .execute()));
  }

  @Override
  public CompletableFuture<List<PlayerRow>> unpaid() {
    return database.read(dsl ->
        dsl
            .select(SND_MATCH_PLAYER.fields())
            .from(SND_MATCH_PLAYER)
            .join(SND_MATCH)
            .on(SND_MATCH.ID.eq(SND_MATCH_PLAYER.MATCH_ID))
            .where(
                SND_MATCH_PLAYER.PAYOUT_STATUS.in(
                    PayoutStatus.PENDING.name(), PayoutStatus.PAYING.name()))
            .orderBy(SND_MATCH.ENDED_AT, SND_MATCH_PLAYER.PLAYER)
            .fetchInto(SND_MATCH_PLAYER)
            .stream()
            .map(JooqMatchStore::toRow)
            .toList());
  }

  @Override
  public CompletableFuture<Long> beginPayout(UUID matchId, UUID player) {
    return database.write(dsl -> {
      var row = fetch(dsl, matchId, player);
      var owed = row.getCreditsOwed();
      return switch (PayoutStatus.valueOf(row.getPayoutStatus())) {
        case NONE, PAID -> 0L;
        case PAYING -> owed < 0 ? owed : row.getCreditsPaid();
        case PENDING -> {
          dsl.update(SND_MATCH_PLAYER)
              .set(SND_MATCH_PLAYER.PAYOUT_STATUS, PayoutStatus.PAYING.name())
              .set(SND_MATCH_PLAYER.CREDITS_PAID, owed < 0 ? 0L : owed)
              .where(SND_MATCH_PLAYER.MATCH_ID.eq(matchId.toString()))
              .and(SND_MATCH_PLAYER.PLAYER.eq(player.toString()))
              .execute();
          yield owed;
        }
      };
    });
  }

  @Override
  public CompletableFuture<Void> finishPayout(UUID matchId, UUID player, long paid) {
    return Writes.done(
        database.write(dsl -> {
          // The row refuses an amount that exceeds or opposes what was owed.
          var _ = toRow(fetch(dsl, matchId, player)).paid(paid);
          var updated =
              dsl.update(SND_MATCH_PLAYER)
                  .set(SND_MATCH_PLAYER.PAYOUT_STATUS, PayoutStatus.PAID.name())
                  .set(SND_MATCH_PLAYER.CREDITS_PAID, paid)
                  .where(SND_MATCH_PLAYER.MATCH_ID.eq(matchId.toString()))
                  .and(SND_MATCH_PLAYER.PLAYER.eq(player.toString()))
                  .and(SND_MATCH_PLAYER.PAYOUT_STATUS.eq(PayoutStatus.PAYING.name()))
                  .execute();
          if (updated != 1) {
            throw new IllegalStateException(
                player + " in match " + matchId + " was not paying; nothing to finish");
          }
          return true;
        }));
  }

  @Override
  public CompletableFuture<List<PlayerRow>> players(UUID matchId) {
    return database.read(dsl ->
        dsl
            .selectFrom(SND_MATCH_PLAYER)
            .where(SND_MATCH_PLAYER.MATCH_ID.eq(matchId.toString()))
            .orderBy(SND_MATCH_PLAYER.PLAYER)
            .fetch()
            .stream()
            .map(JooqMatchStore::toRow)
            .toList());
  }

  @Override
  public CompletableFuture<Career> career(UUID player) {
    return database.read(dsl -> {
      var rows =
          dsl
              .selectFrom(SND_MATCH_PLAYER)
              .where(SND_MATCH_PLAYER.PLAYER.eq(player.toString()))
              .fetch()
              .stream()
              .map(JooqMatchStore::toRow)
              .toList();
      return new Career(
          rows.size(),
          (int) rows.stream().filter(row -> row.outcome() == Outcome.WIN).count(),
          (int) rows.stream().filter(row -> row.outcome() == Outcome.LOSE).count(),
          rows.stream().mapToInt(PlayerRow::kills).sum(),
          rows.stream().mapToInt(PlayerRow::deaths).sum());
    });
  }

  private static SndMatchPlayerRecord fetch(DSLContext dsl, UUID matchId, UUID player) {
    var row =
        dsl.selectFrom(SND_MATCH_PLAYER)
            .where(SND_MATCH_PLAYER.MATCH_ID.eq(matchId.toString()))
            .and(SND_MATCH_PLAYER.PLAYER.eq(player.toString()))
            .fetchOne();
    if (row == null) {
      throw new IllegalStateException(player + " has no row in match " + matchId);
    }
    return row;
  }

  private static PlayerRow toRow(SndMatchPlayerRecord row) {
    return new PlayerRow(
        UUID.fromString(row.getMatchId()),
        UUID.fromString(row.getPlayer()),
        TeamColor.valueOf(row.getTeam()),
        row.getKit(),
        row.getKills(),
        row.getDeaths(),
        Outcome.valueOf(row.getResult()),
        CurrencyId.fromKey(row.getCurrency()),
        row.getCreditsOwed(),
        PayoutStatus.valueOf(row.getPayoutStatus()),
        row.getCreditsPaid());
  }
}
