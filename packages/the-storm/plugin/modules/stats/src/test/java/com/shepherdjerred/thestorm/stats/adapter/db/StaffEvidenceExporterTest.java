package com.shepherdjerred.thestorm.stats.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Base64;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class StaffEvidenceExporterTest {
  @TempDir Path tempDir;

  @Test
  void exportsMiningWithoutOptionalSourcesAndFailsWhenAnEnabledSourceIsMissing() {
    try (var db = StormDatabase.open(tempDir.resolve("partial.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      db.write(
              dsl -> {
                dsl.execute(
                    """
                    INSERT INTO stats_mining_sample
                    (event_id, player_uuid, player_name, world, started_at, ended_at,
                     diamond_ore, other_blocks, active_ms, placed_ore_excluded)
                    VALUES ('11111111-1111-4111-8111-111111111111',
                            '22222222-2222-4222-8222-222222222222', 'Alice', 'world',
                            '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1, 2, 3, 0)
                    """);
                return true;
              })
          .join();
      var partial =
          new StaffEvidenceExporter(db, new StaffEvidenceExporter.Sources(false, false, false));
      assertThat(partial.copyPage().join()).isEqualTo(1);
      var broken =
          new StaffEvidenceExporter(db, new StaffEvidenceExporter.Sources(true, false, false));
      assertThatThrownBy(() -> broken.copyPage().join())
          .hasRootCauseInstanceOf(java.sql.SQLException.class);
    }
  }

  @Test
  void exportsRetainedEventsExactlyOnceAndKeepsResetInOrder() {
    try (var db = StormDatabase.open(tempDir.resolve("staff.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      db.write(
              dsl -> {
                dsl.execute(
                    "CREATE TABLE safety_submission (id TEXT, player TEXT, name TEXT, surface TEXT, audience TEXT, original_text TEXT, object_ref TEXT)");
                dsl.execute(
                    "CREATE TABLE safety_event (sequence INTEGER, submission_id TEXT, created_at TEXT, outcome TEXT, details TEXT)");
                dsl.execute(
                    "CREATE TABLE safety_stats_reset (sequence INTEGER, player TEXT, created_at TEXT, source_sequence BIGINT)");
                dsl.execute(
                    "CREATE TABLE essentials_moderation_log (id INTEGER, target TEXT, action TEXT, actor TEXT, actor_name TEXT, reason TEXT, at BIGINT, expires_at BIGINT)");
                dsl.execute(
                    "CREATE TABLE chat_mute_audit (sequence INTEGER, player TEXT, action TEXT, issuer TEXT, reason TEXT, at_ms BIGINT, until_ms BIGINT)");
                dsl.execute(
                    "CREATE TABLE chat_stats_reset (sequence INTEGER, player TEXT, at_ms BIGINT, source_sequence BIGINT)");
                dsl.execute(
                    "CREATE TABLE essentials_stats_reset (sequence INTEGER, player TEXT, at_ms BIGINT, source_sequence BIGINT)");
                dsl.execute(
                    "INSERT INTO safety_submission VALUES ('a', '11111111-1111-4111-8111-111111111111', 'Alice', 'anticheat', 'staff', 'flag', 'world')");
                dsl.execute(
                    "INSERT INTO safety_event VALUES (1, 'a', '2026-01-01T00:00:00Z', 'grim-flag', '')");
                dsl.execute(
                    "INSERT INTO safety_stats_reset VALUES (1, '11111111-1111-4111-8111-111111111111', '2026-01-02T00:00:00Z', 1)");
                dsl.execute(
                    "INSERT INTO essentials_moderation_log VALUES (1, '11111111-1111-4111-8111-111111111111', 'ban', NULL, 'Admin', 'reason', 1767225600000, NULL)");
                return true;
              })
          .join();
      var exporter =
          new StaffEvidenceExporter(db, new StaffEvidenceExporter.Sources(true, true, true));
      assertThat(exporter.copyPage().join()).isEqualTo(3);
      assertThat(exporter.copyPage().join()).isZero();
      var json =
          db.read(dsl ->
                  dsl.fetch("SELECT event_json FROM stats_outbox ORDER BY seq")
                      .map(row -> row.get("event_json", String.class)))
              .join();
      assertThat(json).hasSize(3);
      assertThat(json.get(0)).contains("\"type\":\"staff_evidence\"", "\"source\":\"grim\"");
      assertThat(json.get(1)).contains("\"type\":\"staff_safety_reset\"");
      assertThat(json.get(2)).contains("\"type\":\"staff_moderation\"", "\"expiresAt\":null");
      var original = "x".repeat(1_300_000);
      db.write(
              dsl -> {
                dsl.execute(
                    "INSERT INTO safety_submission VALUES ('b', '11111111-1111-4111-8111-111111111111', 'Alice', 'chat', 'staff', ?, '')",
                    original);
                dsl.execute(
                    "INSERT INTO safety_event VALUES (2, 'b', '2026-01-03T00:00:00Z', 'allowed', '')");
                return true;
              })
          .join();
      assertThat(exporter.copyPage().join()).isEqualTo(1);
      assertThat(exporter.copyPage().join()).isEqualTo(1);
      assertThat(exporter.copyPage().join()).isZero();
      var parts =
          db.read(dsl ->
                  dsl.fetch(
                          "SELECT event_json FROM stats_outbox WHERE json_extract(event_json, '$.type') = 'staff_evidence_chunk' ORDER BY seq")
                      .map(row -> row.get("event_json", String.class)))
              .join();
      assertThat(parts).hasSizeGreaterThan(1);
      var mapper = tools.jackson.databind.json.JsonMapper.builder().build();
      var assembled = new ByteArrayOutputStream();
      for (var part : parts) {
        var bytes = Base64.getDecoder().decode(mapper.readTree(part).get("data").asString());
        assembled.writeBytes(bytes);
      }
      assertThat(mapper.readTree(assembled.toString(StandardCharsets.UTF_8)).get("text").asString())
          .isEqualTo(original);
      db.write(
              dsl -> {
                dsl.execute(
                    "INSERT INTO chat_mute_audit VALUES (1, ?, 'mute', ?, ?, 1767225600000, 1767312000000)",
                    "11111111-1111-4111-8111-111111111111",
                    "Admin",
                    original);
                return true;
              })
          .join();
      assertThat(exporter.copyPage().join()).isEqualTo(1);
      assertThat(exporter.copyPage().join()).isEqualTo(1);
      assertThat(exporter.copyPage().join()).isZero();
      var moderationParts =
          db.read(dsl ->
                  dsl.fetch(
                          "SELECT event_json FROM stats_outbox WHERE json_extract(event_json, '$.type') = 'staff_moderation_chunk' ORDER BY seq")
                      .map(row -> row.get("event_json", String.class)))
              .join();
      assertThat(moderationParts).hasSizeGreaterThan(100);
      var moderation = new ByteArrayOutputStream();
      for (var part : moderationParts) {
        var chunk = mapper.readTree(part);
        assertThat(chunk.get("source").asString()).isEqualTo("chat");
        assertThat(chunk.get("sourceSequence").asLong()).isEqualTo(1);
        moderation.writeBytes(Base64.getDecoder().decode(chunk.get("data").asString()));
      }
      assertThat(
              mapper.readTree(moderation.toString(StandardCharsets.UTF_8)).get("reason").asString())
          .isEqualTo(original);
      db.write(
              dsl -> {
                dsl.execute(
                    "INSERT INTO safety_submission VALUES ('c', '11111111-1111-4111-8111-111111111111', 'Alice', 'chat', 'staff', 'small', '')");
                dsl.execute(
                    "INSERT INTO safety_event VALUES (3, 'c', '2026-01-04T00:00:00Z', 'allowed', '')");
                dsl.execute(
                    "INSERT INTO safety_event VALUES (4, 'c', '2026-01-04T00:00:01Z', 'allowed', '')");
                return true;
              })
          .join();
      assertThat(exporter.copyPage().join()).isEqualTo(2);
      assertThat(exporter.copyPage().join()).isZero();
    }
  }
}
