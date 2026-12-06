package com.shepherdjerred.thestorm.discord.adapter.db;

import static com.shepherdjerred.thestorm.discord.adapter.db.generated.Tables.DISCORD_HOST_WELCOME;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.discord.app.HostWelcomeRecord;
import com.shepherdjerred.thestorm.discord.app.HostWelcomeStore;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** {@link HostWelcomeStore} in SQLite. */
public final class JooqHostWelcomeStore implements HostWelcomeStore {

  private final StormDatabase database;

  public JooqHostWelcomeStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Optional<HostWelcomeRecord>> find(UUID player) {
    return database.read(dsl ->
        dsl.selectFrom(DISCORD_HOST_WELCOME)
            .where(DISCORD_HOST_WELCOME.PLAYER.eq(player.toString()))
            .fetchOptional(JooqHostWelcomeStore::toRecord));
  }

  @Override
  public CompletableFuture<Void> save(HostWelcomeRecord record) {
    return database
        .write(dsl ->
            dsl.insertInto(
                    DISCORD_HOST_WELCOME,
                    DISCORD_HOST_WELCOME.PLAYER,
                    DISCORD_HOST_WELCOME.PLAYER_NAME,
                    DISCORD_HOST_WELCOME.FIRST_SEEN_MS,
                    DISCORD_HOST_WELCOME.WELCOMED_MS,
                    DISCORD_HOST_WELCOME.WELCOME_TEXT,
                    DISCORD_HOST_WELCOME.WATCH_UNTIL_MS)
                .values(
                    record.player().toString(),
                    record.playerName(),
                    record.firstSeen().toEpochMilli(),
                    record.welcomedAt().map(Instant::toEpochMilli).orElse(null),
                    record.welcomeText().orElse(null),
                    record.watchUntil().toEpochMilli())
                .onConflict(DISCORD_HOST_WELCOME.PLAYER)
                .doUpdate()
                .set(DISCORD_HOST_WELCOME.PLAYER_NAME, record.playerName())
                .set(
                    DISCORD_HOST_WELCOME.WELCOMED_MS,
                    record.welcomedAt().map(Instant::toEpochMilli).orElse(null))
                .set(DISCORD_HOST_WELCOME.WELCOME_TEXT, record.welcomeText().orElse(null))
                .set(DISCORD_HOST_WELCOME.WATCH_UNTIL_MS, record.watchUntil().toEpochMilli())
                .execute())
        .thenAccept(rows -> {});
  }

  @Override
  public CompletableFuture<Void> extendWatch(UUID player, Instant newWatchUntil) {
    var millis = newWatchUntil.toEpochMilli();
    return database
        .write(dsl ->
            dsl.update(DISCORD_HOST_WELCOME)
                .set(DISCORD_HOST_WELCOME.WATCH_UNTIL_MS, millis)
                .where(DISCORD_HOST_WELCOME.PLAYER.eq(player.toString()))
                .and(DISCORD_HOST_WELCOME.WATCH_UNTIL_MS.lt(millis))
                .execute())
        .thenAccept(rows -> {});
  }

  @Override
  public CompletableFuture<List<String>> recentWelcomes(int limit) {
    return database.read(dsl ->
        dsl.select(DISCORD_HOST_WELCOME.WELCOME_TEXT)
            .from(DISCORD_HOST_WELCOME)
            .where(DISCORD_HOST_WELCOME.WELCOME_TEXT.isNotNull())
            .orderBy(DISCORD_HOST_WELCOME.WELCOMED_MS.desc())
            .limit(limit)
            .fetch(DISCORD_HOST_WELCOME.WELCOME_TEXT));
  }

  @Override
  public CompletableFuture<List<HostWelcomeRecord>> activeWatches(Instant now) {
    return database.read(dsl ->
        dsl.selectFrom(DISCORD_HOST_WELCOME)
            .where(DISCORD_HOST_WELCOME.WATCH_UNTIL_MS.gt(now.toEpochMilli()))
            .fetch(JooqHostWelcomeStore::toRecord));
  }

  @Override
  public CompletableFuture<Void> reset(UUID player) {
    return database
        .write(dsl ->
            dsl.deleteFrom(DISCORD_HOST_WELCOME)
                .where(DISCORD_HOST_WELCOME.PLAYER.eq(player.toString()))
                .execute())
        .thenAccept(rows -> {});
  }

  private static HostWelcomeRecord toRecord(
      com.shepherdjerred.thestorm.discord.adapter.db.generated.tables.records
              .DiscordHostWelcomeRecord
          row) {
    var welcomedMs = row.getWelcomedMs();
    return new HostWelcomeRecord(
        UUID.fromString(row.getPlayer()),
        row.getPlayerName(),
        Instant.ofEpochMilli(row.getFirstSeenMs()),
        welcomedMs == null ? Optional.empty() : Optional.of(Instant.ofEpochMilli(welcomedMs)),
        Optional.ofNullable(row.getWelcomeText()),
        Instant.ofEpochMilli(row.getWatchUntilMs()));
  }
}
