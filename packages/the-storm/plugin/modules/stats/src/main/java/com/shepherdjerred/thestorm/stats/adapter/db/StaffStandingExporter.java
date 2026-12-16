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
import org.jspecify.annotations.Nullable;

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

  public record Dependencies(
      StormDatabase database,
      Optional<ModerationService> moderation,
      Optional<ChatService> chat,
      InstantSource time,
      Supplier<UUID> ids) {}

  public StaffStandingExporter(Dependencies deps) {
    this.database = deps.database();
    this.moderation = deps.moderation();
    this.chat = deps.chat();
    this.time = deps.time();
    this.ids = deps.ids();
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
            var ban = banStanding(player);
            var mute = muteStanding(player);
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
                    ban.active(),
                    ban.expiresAt(),
                    mute.active(),
                    mute.expiresAt()));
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

  private Standing banStanding(UUID player) {
    if (moderation.isEmpty() || !moderation.orElseThrow().ready()) return new Standing(null, null);
    try {
      var ban = moderation.orElseThrow().banStatusNow(player);
      return new Standing(ban.active(), ban.expiresAt().map(Instant::toString).orElse(null));
    } catch (IllegalStateException ignored) {
      return new Standing(null, null);
    }
  }

  private Standing muteStanding(UUID player) {
    if (chat.isEmpty() || !chat.orElseThrow().standingReady(player))
      return new Standing(null, null);
    var mute = chat.orElseThrow().activeMuteExpiry(player);
    if (!chat.orElseThrow().standingReady(player)) return new Standing(null, null);
    return new Standing(mute.isPresent(), mute.map(Instant::toString).orElse(null));
  }

  private record Standing(@Nullable Boolean active, @Nullable String expiresAt) {}

  private record Page(int count, String cursor, Instant nextScan) {}
}
