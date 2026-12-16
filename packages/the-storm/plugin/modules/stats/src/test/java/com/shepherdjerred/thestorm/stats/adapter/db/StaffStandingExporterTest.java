package com.shepherdjerred.thestorm.stats.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.essentials.app.ModerationService;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class StaffStandingExporterTest {
  @TempDir Path tempDir;

  @Test
  void snapshotsLiveServicesAndDefersResetMarkersUntilSupported() {
    var player = UUID.fromString("11111111-1111-4111-8111-111111111111");
    var eventId = UUID.fromString("22222222-2222-4222-8222-222222222222");
    var time = InstantSource.fixed(Instant.parse("2026-01-01T00:00:00Z"));
    try (var db = StormDatabase.open(tempDir.resolve("standing.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      db.write(
              dsl -> {
                dsl.execute(
                    "INSERT INTO stats_player VALUES (?, 'Alice', 'alice', 0, 0, 0, 0, 0, 0, 0, 0)",
                    player.toString());
                dsl.execute(
                    "CREATE TABLE chat_mute_audit (sequence INTEGER, player TEXT, action TEXT, issuer TEXT, reason TEXT, at_ms BIGINT, until_ms BIGINT)");
                dsl.execute(
                    "CREATE TABLE chat_stats_reset (sequence INTEGER, player TEXT, at_ms BIGINT, source_sequence BIGINT)");
                return true;
              })
          .join();
      var chat = mock(ChatService.class);
      var moderation = mock(ModerationService.class);
      when(chat.standingReady(player)).thenReturn(true);
      when(moderation.ready()).thenReturn(true);
      when(moderation.banStatusNow(player))
          .thenReturn(new ModerationService.BanStatus(false, Optional.empty()));
      when(chat.activeMuteExpiry(player))
          .thenReturn(Optional.of(Instant.parse("2026-01-02T00:00:00Z")));
      var standing =
          new StaffStandingExporter(
              new StaffStandingExporter.Dependencies(
                  db, Optional.of(moderation), Optional.of(chat), time, () -> eventId));
      assertThat(standing.copyPage().join()).isEqualTo(1);
      var json =
          db.read(dsl ->
                  Objects.requireNonNull(dsl.fetchOne("SELECT event_json FROM stats_outbox"))
                      .get(0, String.class))
              .join();
      assertThat(json)
          .contains(
              "\"sourceSequence\":1",
              "\"banned\":false",
              "\"muted\":true",
              "2026-01-02T00:00:00Z",
              eventId.toString());
      assertThat(standing.copyPage().join()).isZero();
      db.write(
              dsl -> {
                dsl.execute(
                    "INSERT INTO chat_stats_reset VALUES (1, ?, 1767225600000, 0)",
                    player.toString());
                return true;
              })
          .join();
      var evidence =
          new StaffEvidenceExporter(db, new StaffEvidenceExporter.Sources(false, true, false));
      evidence.copyPage(false).join();
      evidence.copyPage(true).join();
      var reset =
          db.read(dsl ->
                  Objects.requireNonNull(
                          dsl.fetchOne(
                              "SELECT event_json FROM stats_outbox WHERE json_extract(event_json, '$.type') = 'staff_standing_reset'"))
                      .get(0, String.class))
              .join();
      assertThat(reset).contains("\"sourceSequence\":1", player.toString());
      assertThat(evidence.copyPage(true).join()).isZero();
    }
  }

  @Test
  void absentServicesAreUnknown() {
    try (var db = StormDatabase.open(tempDir.resolve("unknown.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      db.write(
              dsl -> {
                dsl.execute(
                    "INSERT INTO stats_player VALUES ('11111111-1111-4111-8111-111111111111', 'Alice', 'alice', 0, 0, 0, 0, 0, 0, 0, 0)");
                return true;
              })
          .join();
      new StaffStandingExporter(
              new StaffStandingExporter.Dependencies(
                  db, Optional.empty(), Optional.empty(), InstantSource.system(), UUID::randomUUID))
          .copyPage()
          .join();
      var json =
          db.read(dsl ->
                  Objects.requireNonNull(dsl.fetchOne("SELECT event_json FROM stats_outbox"))
                      .get(0, String.class))
              .join();
      assertThat(json).contains("\"banned\":null", "\"muted\":null");
    }
  }

  @Test
  void retriesEntirePageAfterTransactionRollsBack() {
    try (var db = StormDatabase.open(tempDir.resolve("retry.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      db.write(
              dsl -> {
                dsl.execute(
                    "INSERT INTO stats_player VALUES ('11111111-1111-4111-8111-111111111111', 'Alice', 'alice', 0, 0, 0, 0, 0, 0, 0, 0)");
                dsl.execute(
                    "INSERT INTO stats_player VALUES ('zzz', 'bad', 'bad', 0, 0, 0, 0, 0, 0, 0, 0)");
                return true;
              })
          .join();
      var exporter =
          new StaffStandingExporter(
              new StaffStandingExporter.Dependencies(
                  db,
                  Optional.empty(),
                  Optional.empty(),
                  InstantSource.system(),
                  UUID::randomUUID));
      assertThatThrownBy(() -> exporter.copyPage().join())
          .hasRootCauseInstanceOf(IllegalArgumentException.class);
      assertThat(db.read(dsl -> dsl.fetchCount(org.jooq.impl.DSL.table("stats_outbox"))).join())
          .isZero();
      db.write(
              dsl -> {
                dsl.execute("DELETE FROM stats_player WHERE player_uuid = 'zzz'");
                return true;
              })
          .join();
      assertThat(exporter.copyPage().join()).isEqualTo(1);
      assertThat(db.read(dsl -> dsl.fetchCount(org.jooq.impl.DSL.table("stats_outbox"))).join())
          .isEqualTo(1);
    }
  }
}
