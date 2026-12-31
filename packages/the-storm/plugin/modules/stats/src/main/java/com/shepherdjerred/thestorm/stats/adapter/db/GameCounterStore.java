package com.shepherdjerred.thestorm.stats.adapter.db;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.GameCounterWire;
import com.shepherdjerred.thestorm.stats.domain.WorldClassifier;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/**
 * Saves gameplay totals by hour and moves them to the outbox. Counts wait here, not in the outbox,
 * until storm-stats says it accepts them, so an older storm-stats never sees the event. All work
 * runs on the database writer.
 */
public final class GameCounterStore {
  private final StormDatabase database;

  public GameCounterStore(StormDatabase database) {
    this.database = database;
  }

  /**
   * Adds {@code batch} to the hour containing {@code at}. Returns the counts kept as {@link
   * GameCounters#OTHER}, because their subkey was undeclared or past the limit.
   */
  public CompletableFuture<Map<GameCounter, Long>> save(GameCounters.Batch batch, Instant at) {
    return database.write(dsl -> {
      batch
          .started()
          .forEach((counter, since) ->
              dsl.execute(
                  """
                  INSERT INTO stats_counter_tracking (counter, since_ms) VALUES (?, ?)
                  ON CONFLICT(counter) DO NOTHING
                  """,
                  counter.key(),
                  since.toEpochMilli()));
      long bucket = at.truncatedTo(ChronoUnit.HOURS).toEpochMilli();
      var folded = new EnumMap<GameCounter, Long>(GameCounter.class);
      batch
          .counts()
          .forEach((cell, count) -> {
            var subkey = admit(dsl, cell);
            if (subkey.equals(GameCounters.OTHER)) {
              folded.merge(cell.counter(), count, Long::sum);
            }
            dsl.execute(
                """
                INSERT INTO stats_counter_pending (bucket_ms, counter, subkey, world, amount)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(bucket_ms, counter, subkey, world)
                DO UPDATE SET amount = amount + excluded.amount
                """,
                bucket,
                cell.counter().key(),
                subkey,
                WorldClassifier.classifyWorld(cell.world(), false).wire(),
                count);
          });
      return Map.copyOf(folded);
    });
  }

  private static String admit(DSLContext dsl, GameCounters.Cell cell) {
    if (cell.subkey().equals(GameCounters.OTHER)) {
      return GameCounters.OTHER;
    }
    var key = cell.counter().key();
    var known =
        dsl.fetchOne(
            "SELECT 1 FROM stats_counter_subkey WHERE counter = ? AND subkey = ?",
            key,
            cell.subkey());
    if (known != null) {
      return cell.subkey();
    }
    int admitted =
        dsl.execute(
            """
            INSERT INTO stats_counter_subkey (counter, subkey)
            SELECT ?, ? WHERE (SELECT COUNT(*) FROM stats_counter_subkey WHERE counter = ?) < ?
            """,
            key,
            cell.subkey(),
            key,
            cell.counter().maxSubkeys());
    return admitted == 1 ? cell.subkey() : GameCounters.OTHER;
  }

  /**
   * Moves saved counts to the outbox, oldest hour first, in at most one event per id. Does nothing
   * while an earlier one is still queued, so an outage cannot fill the outbox. Counts leave this
   * store in the transaction that queues them, so each is sent under exactly one event id. Returns
   * the number of events queued.
   */
  public CompletableFuture<Integer> enqueue(List<UUID> ids, Instant at) {
    return database.write(dsl -> {
      if (dsl.fetchOne(
              "SELECT 1 FROM stats_outbox WHERE json_extract(event_json, '$.type') = ? LIMIT 1",
              GameCounterWire.TYPE)
          != null) {
        return 0;
      }
      var tracked = tracked(dsl);
      if (tracked.isEmpty()) {
        return 0;
      }
      int queued = 0;
      for (var id : ids) {
        var bucket = oldestBucket(dsl, at);
        var rows = take(dsl, bucket);
        boolean more = dsl.fetchOne("SELECT 1 FROM stats_counter_pending LIMIT 1") != null;
        var totals =
            new GameCounterWire.Counts(
                Instant.ofEpochMilli(bucket).toString(), rows, more ? List.of() : tracked);
        StaffEvidenceExporter.enqueue(
            dsl,
            id.toString(),
            at,
            new GameCounterWire.Event(GameCounterWire.TYPE, id.toString(), at.toString(), totals));
        queued++;
        if (!more) {
          break;
        }
      }
      return queued;
    });
  }

  private static List<GameCounterWire.Tracked> tracked(DSLContext dsl) {
    return dsl.fetch("SELECT counter, since_ms FROM stats_counter_tracking ORDER BY counter")
        .map(row ->
            new GameCounterWire.Tracked(
                row.get("counter", String.class),
                Instant.ofEpochMilli(row.get("since_ms", Long.class)).toString()));
  }

  private static long oldestBucket(DSLContext dsl, Instant at) {
    var oldest =
        dsl.fetchOne("SELECT bucket_ms FROM stats_counter_pending ORDER BY bucket_ms LIMIT 1");
    return oldest == null
        ? at.truncatedTo(ChronoUnit.HOURS).toEpochMilli()
        : oldest.get("bucket_ms", Long.class);
  }

  private static List<GameCounterWire.Row> take(DSLContext dsl, long bucket) {
    var rows =
        dsl.fetch(
                """
                SELECT counter, subkey, world, amount FROM stats_counter_pending
                WHERE bucket_ms = ? ORDER BY counter, subkey, world LIMIT ?
                """,
                bucket,
                GameCounterWire.MAX_ROWS)
            .map(row ->
                new GameCounterWire.Row(
                    row.get("counter", String.class),
                    row.get("subkey", String.class),
                    row.get("world", String.class),
                    row.get("amount", Long.class)));
    for (var row : rows) {
      dsl.execute(
          """
          DELETE FROM stats_counter_pending
          WHERE bucket_ms = ? AND counter = ? AND subkey = ? AND world = ?
          """,
          bucket,
          row.key(),
          row.subkey(),
          row.world());
    }
    return rows;
  }
}
