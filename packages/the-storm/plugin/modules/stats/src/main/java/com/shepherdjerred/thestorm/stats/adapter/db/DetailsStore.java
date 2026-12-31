package com.shepherdjerred.thestorm.stats.adapter.db;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import org.jooq.DSLContext;
import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.json.JsonMapper;

/**
 * Queues detail events for rows that changed since they were last queued. What was sent is kept in
 * memory, so each server start sends everything once more and repairs a storm-stats that lost data.
 * So does a player reset.
 */
public final class DetailsStore {
  /** storm-stats takes 2 MiB per request, and one it can't take would block the queue. */
  static final int MAX_EVENT_BYTES = 1_000_000;

  private static final String RESET_CURSOR = "player-reset";
  // Sorted maps, so equal rows always serialize the same way.
  private static final JsonMapper JSON =
      JsonMapper.builder().enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS).build();

  private final StormDatabase database;
  private final Map<Sent, UUID> sent = new ConcurrentHashMap<>();

  private record Sent(String type, String key) {}

  public DetailsStore(StormDatabase database) {
    this.database = database;
  }

  /**
   * Queues every reset not yet queued. Runs before any stream, so a player's new rows always follow
   * the reset that removes their old ones.
   */
  public CompletableFuture<Integer> enqueueResets() {
    return database
        .write(dsl -> {
          long cursor = StaffEvidenceExporter.cursor(dsl, RESET_CURSOR);
          int resets = 0;
          for (var row :
              dsl.fetch(
                  "SELECT sequence, player, at_ms FROM stats_mining_reset WHERE sequence > ? ORDER BY sequence",
                  cursor)) {
            cursor = row.get("sequence", Long.class);
            enqueue(
                dsl,
                "reset:" + cursor,
                Instant.ofEpochMilli(row.get("at_ms", Long.class)),
                new DetailsWire.PlayerReset(row.get("player", String.class)));
            resets++;
          }
          StaffEvidenceExporter.checkpoint(dsl, RESET_CURSOR, cursor);
          return resets;
        })
        .thenApply(resets -> {
          // storm-stats also removes the player from complete sets, whose rows name no player.
          if (resets > 0) {
            sent.clear();
          }
          return resets;
        });
  }

  /**
   * Queues the changed {@code rows}, which were read at {@code at}. Does nothing while an earlier
   * event of the type is still queued, so an outage can't fill the queue with copies. Returns the
   * number of events queued.
   */
  public <R> CompletableFuture<Integer> enqueue(
      DetailStream<R> stream, List<DetailStream.Row<R>> rows, Instant at) {
    if (rows.isEmpty()) {
      return CompletableFuture.completedFuture(0);
    }
    return database
        .write(dsl -> {
          if (dsl.fetchOne(
                  "SELECT 1 FROM stats_outbox WHERE json_extract(event_json, '$.type') = ? LIMIT 1",
                  stream.type())
              != null) {
            return new Queued(0, Map.of());
          }
          var resetSince = resetSince(dsl, at);
          var hashes = new HashMap<Sent, UUID>();
          var changed = new ArrayList<R>();
          for (var row : rows) {
            var key = new Sent(stream.type(), row.key());
            var hash = nameUuid(JSON.writeValueAsString(row.value()));
            // storm-stats drops what was read before a reset, so don't count it as sent.
            if (!hash.equals(sent.get(key)) && !resetSince.contains(row.key())) {
              hashes.put(key, hash);
              changed.add(row.value());
            }
          }
          int events = 0;
          for (int from = 0; from < changed.size(); from += stream.pages().size()) {
            var page =
                changed.subList(from, Math.min(changed.size(), from + stream.pages().size()));
            enqueue(dsl, at + ":" + events, at, stream.pages().event().apply(page));
            events++;
          }
          return new Queued(events, hashes);
        })
        .thenApply(queued -> {
          sent.putAll(queued.hashes());
          return queued.events();
        });
  }

  private record Queued(int events, Map<Sent, UUID> hashes) {}

  private static Set<String> resetSince(DSLContext dsl, Instant at) {
    return new HashSet<>(
        dsl.fetch("SELECT player FROM stats_mining_reset WHERE at_ms >= ?", at.toEpochMilli())
            .getValues("player", String.class));
  }

  private static void enqueue(DSLContext dsl, String name, Instant at, DetailsWire.Body body) {
    var id = nameUuid("storm-details:" + body.type() + ":" + name).toString();
    var event = new DetailsWire.Event(body.type(), id, at.toString(), body);
    int bytes = JSON.writeValueAsString(event).getBytes(StandardCharsets.UTF_8).length;
    if (bytes > MAX_EVENT_BYTES) {
      throw new IllegalStateException(
          "A " + body.type() + " event has " + bytes + " bytes; the limit is " + MAX_EVENT_BYTES);
    }
    StaffEvidenceExporter.enqueue(dsl, id, at, event);
  }

  private static UUID nameUuid(String text) {
    return UUID.nameUUIDFromBytes(text.getBytes(StandardCharsets.UTF_8));
  }
}
