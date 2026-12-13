package com.shepherdjerred.thestorm.stats.adapter.db;

import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.essentials.app.ModerationService;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

/** Bounded, periodically refreshed snapshots of the services that enforce bans and mutes. */
public final class StaffStandingExporter {
  private final StormDatabase database;
  private final Optional<ModerationService> moderation;
  private final Optional<ChatService> chat;
  private final InstantSource time;
  private final Supplier<UUID> ids;
  private String cursor = "";
  private Instant nextScan = Instant.EPOCH;
  private boolean inFlight;

  public StaffStandingExporter(
      StormDatabase database,
      Optional<ModerationService> moderation,
      Optional<ChatService> chat,
      InstantSource time,
      Supplier<UUID> ids) {
    this.database = database;
    this.moderation = moderation;
    this.chat = chat;
    this.time = time;
    this.ids = ids;
  }

  public synchronized CompletableFuture<Integer> copyPage() {
    if (inFlight) return CompletableFuture.completedFuture(0);
    inFlight = true;
    String startingCursor = cursor;
    Instant scanAt = nextScan;
    return database
        .write(dsl -> {
          var now = time.instant();
          if (now.isBefore(scanAt)
              || dsl.fetchCount(org.jooq.impl.DSL.table("stats_outbox")) >= 3500)
            return new Page(0, startingCursor, scanAt);
          var rows =
              dsl.fetch(
                  "SELECT player_uuid FROM stats_player WHERE player_uuid > ? ORDER BY player_uuid LIMIT 100",
                  startingCursor);
          long sequence = StaffEvidenceExporter.cursor(dsl, "standing-sequence");
          String lastPlayer = startingCursor;
          for (var row : rows) {
            lastPlayer = row.get("player_uuid", String.class);
            UUID player = UUID.fromString(lastPlayer);
            Boolean banned = null;
            String banExpiresAt = null;
            if (moderation.isPresent() && moderation.orElseThrow().ready()) {
              try {
                var ban = moderation.orElseThrow().activeBanNow(player);
                banned = ban.isPresent();
                banExpiresAt =
                    ban.flatMap(value -> value.expiresAt()).map(Instant::toString).orElse(null);
              } catch (IllegalStateException ignored) {
                // A concurrent reset made the service unavailable after its readiness check.
              }
            }
            Boolean muted = null;
            String muteExpiresAt = null;
            if (chat.isPresent() && chat.orElseThrow().standingReady(player)) {
              var mute = chat.orElseThrow().activeMute(player);
              if (chat.orElseThrow().standingReady(player)) {
                muted = mute.isPresent();
                muteExpiresAt = mute.map(value -> value.until().toString()).orElse(null);
              }
            }
            String id = ids.get().toString();
            sequence++;
            StaffEvidenceExporter.enqueue(
                dsl,
                id,
                now,
                new StatsWire.StaffStandingEvent(
                    "staff_standing",
                    id,
                    now.toString(),
                    sequence,
                    lastPlayer,
                    banned,
                    banExpiresAt,
                    muted,
                    muteExpiresAt));
          }
          StaffEvidenceExporter.checkpoint(dsl, "standing-sequence", sequence);
          return rows.size() < 100
              ? new Page(rows.size(), "", now.plus(Duration.ofMinutes(5)))
              : new Page(rows.size(), lastPlayer, scanAt);
        })
        .whenComplete((page, failure) -> {
          synchronized (this) {
            if (failure == null) {
              cursor = page.cursor();
              nextScan = page.nextScan();
            }
            inFlight = false;
          }
        })
        .thenApply(Page::count);
  }

  private record Page(int count, String cursor, Instant nextScan) {}
}
