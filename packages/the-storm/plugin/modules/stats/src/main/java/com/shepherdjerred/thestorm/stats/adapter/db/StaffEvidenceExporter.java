package com.shepherdjerred.thestorm.stats.adapter.db;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;
import org.jooq.Record;
import tools.jackson.databind.json.JsonMapper;

/** Copies bounded pages of the authoritative staff journals to the durable Stats outbox. */
public final class StaffEvidenceExporter {
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final int PAGE_SIZE = 100;
  // Leave room for ordinary live events in the bounded outbox while the backlog drains.
  private static final int MAX_QUEUE_BEFORE_BACKFILL = 3500;
  private final StormDatabase database;
  private final Sources sources;

  /** Optional source modules are resolved from the service registry at startup. */
  public record Sources(boolean safety, boolean chat, boolean essentials) {}

  public StaffEvidenceExporter(StormDatabase database, Sources sources) {
    this.database = database;
    this.sources = sources;
  }

  public CompletableFuture<Integer> copyPage() {
    return copyPage(false);
  }

  public CompletableFuture<Integer> copyPage(boolean standingSupported) {
    return database.write(dsl -> {
      int pending = dsl.fetchCount(org.jooq.impl.DSL.table("stats_outbox"));
      if (pending >= MAX_QUEUE_BEFORE_BACKFILL) return 0;
      return (sources.safety() ? copySafety(dsl) + copyResets(dsl) : 0)
          + (sources.essentials()
              ? copyModeration(dsl)
                  + copyModerationResets(dsl, "essentials")
                  + (standingSupported ? copyStandingResets(dsl, "essentials") : 0)
              : 0)
          + (sources.chat()
              ? copyMutes(dsl)
                  + copyModerationResets(dsl, "chat")
                  + (standingSupported ? copyStandingResets(dsl, "chat") : 0)
              : 0)
          + copyMining(dsl)
          + copyMiningResets(dsl);
    });
  }

  private static int copyMiningResets(DSLContext dsl) {
    long cursor = cursor(dsl, "mining-reset");
    var rows =
        dsl.fetch(
            "SELECT sequence, player, at_ms, source_sequence FROM stats_mining_reset WHERE sequence > ? ORDER BY sequence LIMIT ?",
            cursor,
            PAGE_SIZE);
    for (var row : rows) {
      long sequence = row.get("sequence", Long.class);
      var at = Instant.ofEpochMilli(row.get("at_ms", Long.class));
      String id = eventId("mining-reset", sequence);
      enqueue(
          dsl,
          id,
          at,
          new StatsWire.StaffMiningResetEvent(
              "staff_mining_reset",
              id,
              at.toString(),
              row.get("source_sequence", Long.class),
              row.get("player", String.class)));
      cursor = sequence;
    }
    checkpoint(dsl, "mining-reset", cursor);
    return rows.size();
  }

  private static int copyMutes(DSLContext dsl) {
    long cursor = cursor(dsl, "mutes");
    int copied = 0;
    while (copied < PAGE_SIZE) {
      var row =
          dsl.fetchOne(
              "SELECT * FROM chat_mute_audit WHERE sequence > ? ORDER BY sequence LIMIT 1", cursor);
      if (row == null) break;
      long sequence = row.get("sequence", Long.class);
      var at = Instant.ofEpochMilli(row.get("at_ms", Long.class));
      String id = eventId("mutes", sequence);
      var event =
          new StatsWire.StaffModerationEvent(
              "staff_moderation",
              id,
              at.toString(),
              sequence,
              row.get("player", String.class),
              "chat",
              row.get("action", String.class),
              null,
              row.get("issuer", String.class),
              row.get("reason", String.class),
              Instant.ofEpochMilli(row.get("until_ms", Long.class)).toString());
      if (!enqueueModeration(dsl, event, "mutes")) {
        checkpoint(dsl, "mutes", cursor);
        return copied + 1;
      }
      cursor = sequence;
      copied++;
    }
    checkpoint(dsl, "mutes", cursor);
    return copied;
  }

  private static int copyMining(DSLContext dsl) {
    long cursor = cursor(dsl, "mining");
    var rows =
        dsl.fetch(
            "SELECT * FROM stats_mining_sample WHERE sequence > ? ORDER BY sequence LIMIT ?",
            cursor,
            PAGE_SIZE);
    for (var row : rows) {
      long sequence = row.get("sequence", Long.class);
      var at = Instant.parse(row.get("ended_at", String.class));
      String id = row.get("event_id", String.class);
      enqueue(
          dsl,
          id,
          at,
          new StatsWire.StaffMiningEvent(
              "staff_mining",
              id,
              at.toString(),
              sequence,
              row.get("player_uuid", String.class),
              row.get("player_name", String.class),
              row.get("world", String.class),
              row.get("started_at", String.class),
              row.get("diamond_ore", Integer.class),
              row.get("other_blocks", Integer.class),
              row.get("active_ms", Long.class),
              row.get("placed_ore_excluded", Integer.class)));
      cursor = sequence;
    }
    checkpoint(dsl, "mining", cursor);
    return rows.size();
  }

  private static int copyResets(DSLContext dsl) {
    long cursor = cursor(dsl, "safety-reset");
    var rows =
        dsl.fetch(
            """
            SELECT sequence, player, created_at, source_sequence FROM safety_stats_reset
             WHERE sequence > ? ORDER BY sequence LIMIT ?
            """,
            cursor,
            PAGE_SIZE);
    for (var row : rows) {
      long sequence = row.get("sequence", Long.class);
      var at = Instant.parse(row.get("created_at", String.class));
      String id = eventId("safety-reset", sequence);
      enqueue(
          dsl,
          id,
          at,
          new StatsWire.StaffSafetyResetEvent(
              "staff_safety_reset",
              id,
              at.toString(),
              row.get("source_sequence", Long.class),
              row.get("player", String.class)));
      cursor = sequence;
    }
    checkpoint(dsl, "safety-reset", cursor);
    return rows.size();
  }

  private static int copySafety(DSLContext dsl) {
    long cursor = cursor(dsl, "safety");
    int copied = 0;
    while (copied < PAGE_SIZE) {
      var row =
          dsl.fetchOne(
              """
              SELECT e.sequence, e.created_at, e.outcome, e.details, s.player, s.name,
                     s.surface, s.audience, s.original_text, s.object_ref
                FROM safety_event e JOIN safety_submission s ON s.id = e.submission_id
               WHERE e.sequence > ? ORDER BY e.sequence LIMIT 1
              """,
              cursor);
      if (row == null) break;
      long sequence = row.get("sequence", Long.class);
      var at = Instant.parse(row.get("created_at", String.class));
      String id = eventId("safety", sequence);
      String surface = row.get("surface", String.class);
      var event =
          new StatsWire.StaffEvidenceEvent(
              "staff_evidence",
              id,
              at.toString(),
              sequence,
              row.get("player", String.class),
              row.get("name", String.class),
              surface.equals("anticheat") ? "grim" : "safety",
              surface,
              row.get("audience", String.class),
              row.get("original_text", String.class),
              row.get("outcome", String.class),
              row.get("details", String.class),
              row.get("object_ref", String.class));
      var bytes = JSON.writeValueAsString(event).getBytes(StandardCharsets.UTF_8);
      if (bytes.length > 512_000) {
        if (!copyEvidenceChunks(dsl, event, sequence, bytes)) {
          checkpoint(dsl, "safety", cursor);
          return copied + 1;
        }
      } else {
        enqueue(dsl, id, at, event);
      }
      cursor = sequence;
      copied++;
    }
    checkpoint(dsl, "safety", cursor);
    return copied;
  }

  private static boolean copyEvidenceChunks(
      DSLContext dsl, StatsWire.StaffEvidenceEvent event, long sequence, byte[] bytes) {
    int chunkSize = 12 * 1024;
    int count = (bytes.length + chunkSize - 1) / chunkSize;
    long partialSequence = cursor(dsl, "safety-chunk-sequence");
    int startIndex = partialSequence == sequence ? (int) cursor(dsl, "safety-chunk-index") : 0;
    int endIndex = Math.min(count, startIndex + PAGE_SIZE);
    for (int index = startIndex; index < endIndex; index++) {
      int start = index * chunkSize;
      var data =
          Base64.getEncoder()
              .encodeToString(
                  Arrays.copyOfRange(bytes, start, Math.min(bytes.length, start + chunkSize)));
      String chunkId =
          UUID.nameUUIDFromBytes((event.eventId() + ":" + index).getBytes(StandardCharsets.UTF_8))
              .toString();
      enqueue(
          dsl,
          chunkId,
          Instant.parse(event.occurredAt()),
          new StatsWire.StaffEvidenceChunkEvent(
              "staff_evidence_chunk",
              chunkId,
              event.occurredAt(),
              sequence,
              event.eventId(),
              event.playerUuid(),
              index,
              count,
              data));
    }
    if (endIndex < count) {
      checkpoint(dsl, "safety-chunk-sequence", sequence);
      checkpoint(dsl, "safety-chunk-index", endIndex);
      return false;
    }
    checkpoint(dsl, "safety-chunk-sequence", 0);
    checkpoint(dsl, "safety-chunk-index", 0);
    return true;
  }

  private static int copyModeration(DSLContext dsl) {
    long cursor = cursor(dsl, "moderation");
    int copied = 0;
    while (copied < PAGE_SIZE) {
      Record row =
          dsl.fetchOne(
              """
              SELECT id, target, action, actor, actor_name, reason, at, expires_at
                FROM essentials_moderation_log WHERE id > ? ORDER BY id LIMIT 1
              """,
              cursor);
      if (row == null) break;
      long sequence = row.get("id", Long.class);
      var at = Instant.ofEpochMilli(row.get("at", Long.class));
      Long expires = row.get("expires_at", Long.class);
      String id = eventId("moderation", sequence);
      var event =
          new StatsWire.StaffModerationEvent(
              "staff_moderation",
              id,
              at.toString(),
              sequence,
              row.get("target", String.class),
              "essentials",
              row.get("action", String.class),
              row.get("actor", String.class),
              row.get("actor_name", String.class),
              row.get("reason", String.class),
              expires == null ? null : Instant.ofEpochMilli(expires).toString());
      if (!enqueueModeration(dsl, event, "moderation")) {
        checkpoint(dsl, "moderation", cursor);
        return copied + 1;
      }
      cursor = sequence;
      copied++;
    }
    checkpoint(dsl, "moderation", cursor);
    return copied;
  }

  private static int copyModerationResets(DSLContext dsl, String source) {
    String table = source.equals("chat") ? "chat_stats_reset" : "essentials_stats_reset";
    String cursorName = source + "-reset";
    long cursor = cursor(dsl, cursorName);
    var rows =
        dsl.fetch(
            "SELECT sequence, player, at_ms, source_sequence FROM "
                + table
                + " WHERE sequence > ? ORDER BY sequence LIMIT ?",
            cursor,
            PAGE_SIZE);
    for (var row : rows) {
      long sequence = row.get("sequence", Long.class);
      var at = Instant.ofEpochMilli(row.get("at_ms", Long.class));
      String id = eventId(cursorName, sequence);
      enqueue(
          dsl,
          id,
          at,
          new StatsWire.StaffModerationResetEvent(
              "staff_moderation_reset",
              id,
              at.toString(),
              row.get("source_sequence", Long.class),
              row.get("player", String.class),
              source));
      cursor = sequence;
    }
    checkpoint(dsl, cursorName, cursor);
    return rows.size();
  }

  private static int copyStandingResets(DSLContext dsl, String source) {
    String table = source.equals("chat") ? "chat_stats_reset" : "essentials_stats_reset";
    String cursorName = source + "-standing-reset";
    long current = cursor(dsl, cursorName);
    var rows =
        dsl.fetch(
            "SELECT sequence, player, at_ms FROM "
                + table
                + " WHERE sequence > ? ORDER BY sequence LIMIT ?",
            current,
            PAGE_SIZE);
    for (var row : rows) {
      current = row.get("sequence", Long.class);
      var at = Instant.ofEpochMilli(row.get("at_ms", Long.class));
      String id = eventId(cursorName, current);
      enqueue(
          dsl,
          id,
          at,
          new StatsWire.StaffStandingResetEvent(
              "staff_standing_reset",
              id,
              at.toString(),
              cursor(dsl, "standing-sequence"),
              row.get("player", String.class)));
    }
    checkpoint(dsl, cursorName, current);
    return rows.size();
  }

  /**
   * Keep each source's checkpoint behind a partially exported record until all pieces are durable.
   */
  private static boolean enqueueModeration(
      DSLContext dsl, StatsWire.StaffModerationEvent event, String sourceCursor) {
    var bytes = JSON.writeValueAsString(event).getBytes(StandardCharsets.UTF_8);
    if (bytes.length <= 512_000) {
      enqueue(dsl, event.eventId(), Instant.parse(event.occurredAt()), event);
      return true;
    }
    int chunkSize = 12 * 1024;
    int count = (bytes.length + chunkSize - 1) / chunkSize;
    String sequenceCursor = sourceCursor + "-chunk-sequence";
    String indexCursor = sourceCursor + "-chunk-index";
    int start =
        cursor(dsl, sequenceCursor) == event.sourceSequence() ? (int) cursor(dsl, indexCursor) : 0;
    int end = Math.min(count, start + PAGE_SIZE);
    for (int index = start; index < end; index++) {
      int offset = index * chunkSize;
      String data =
          Base64.getEncoder()
              .encodeToString(
                  Arrays.copyOfRange(bytes, offset, Math.min(bytes.length, offset + chunkSize)));
      String chunkId =
          UUID.nameUUIDFromBytes((event.eventId() + ":" + index).getBytes(StandardCharsets.UTF_8))
              .toString();
      String actorName = event.actorName();
      int maxNameChars =
          actorName.offsetByCodePoints(
              0, Math.min(128, actorName.codePointCount(0, actorName.length())));
      enqueue(
          dsl,
          chunkId,
          Instant.parse(event.occurredAt()),
          new StatsWire.StaffModerationChunkEvent(
              "staff_moderation_chunk",
              chunkId,
              event.occurredAt(),
              event.sourceSequence(),
              event.eventId(),
              event.playerUuid(),
              event.source(),
              event.actorUuid(),
              actorName.substring(0, maxNameChars),
              event.action(),
              event.expiresAt(),
              index,
              count,
              data));
    }
    if (end < count) {
      checkpoint(dsl, sequenceCursor, event.sourceSequence());
      checkpoint(dsl, indexCursor, end);
      return false;
    }
    checkpoint(dsl, sequenceCursor, 0);
    checkpoint(dsl, indexCursor, 0);
    return true;
  }

  private static String eventId(String source, long sequence) {
    return UUID.nameUUIDFromBytes(
            ("storm-staff:" + source + ":" + sequence).getBytes(StandardCharsets.UTF_8))
        .toString();
  }

  static long cursor(DSLContext dsl, String source) {
    var row =
        dsl.fetchOne("SELECT last_id FROM stats_staff_export_cursor WHERE source = ?", source);
    return row == null ? 0 : row.get("last_id", Long.class);
  }

  static void checkpoint(DSLContext dsl, String source, long sequence) {
    dsl.execute(
        """
        INSERT INTO stats_staff_export_cursor (source, last_id) VALUES (?, ?)
        ON CONFLICT(source) DO UPDATE SET last_id = excluded.last_id
        """,
        source,
        sequence);
  }

  static void enqueue(DSLContext dsl, String id, Instant at, StatsWire.IngestEvent event) {
    dsl.execute(
        """
        INSERT INTO stats_outbox (event_id, occurred_ms, event_json) VALUES (?, ?, ?)
        ON CONFLICT(event_id) DO NOTHING
        """,
        id,
        at.toEpochMilli(),
        JSON.writeValueAsString(event));
  }
}
