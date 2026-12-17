package com.shepherdjerred.thestorm.essentials.adapter.db;

import static com.shepherdjerred.thestorm.essentials.adapter.db.generated.Tables.ESSENTIALS_MODERATION_LOG;
import static com.shepherdjerred.thestorm.essentials.adapter.db.generated.Tables.ESSENTIALS_WARNING_DELIVERIES;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.essentials.adapter.db.generated.tables.records.EssentialsModerationLogRecord;
import com.shepherdjerred.thestorm.essentials.app.store.ModerationLogStore;
import com.shepherdjerred.thestorm.essentials.domain.moderation.Actor;
import com.shepherdjerred.thestorm.essentials.domain.moderation.AuditEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.LoggedEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.ModerationAction;
import com.shepherdjerred.thestorm.essentials.domain.moderation.PendingWarning;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.Record;
import org.jspecify.annotations.Nullable;

/**
 * {@link ModerationLogStore} over {@code essentials_moderation_log}, whose rows are never updated,
 * and {@code essentials_warning_deliveries}, which records when each warning reached its player.
 */
public final class JooqModerationLogStore implements ModerationLogStore {

  private static final String WARN = ModerationAction.WARN.id();

  private final StormDatabase database;

  public JooqModerationLogStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Void> append(AuditEntry entry) {
    return database
        .write(dsl -> {
          var id =
              dsl.insertInto(ESSENTIALS_MODERATION_LOG)
                  .set(ESSENTIALS_MODERATION_LOG.TARGET, entry.target().toString())
                  .set(ESSENTIALS_MODERATION_LOG.ACTION, entry.action().id())
                  .set(
                      ESSENTIALS_MODERATION_LOG.ACTOR,
                      entry.actor().uuid().map(UUID::toString).orElse(null))
                  .set(ESSENTIALS_MODERATION_LOG.ACTOR_NAME, entry.actor().name())
                  .set(ESSENTIALS_MODERATION_LOG.REASON, entry.reason())
                  .set(ESSENTIALS_MODERATION_LOG.AT, entry.at().toEpochMilli())
                  .set(
                      ESSENTIALS_MODERATION_LOG.EXPIRES_AT,
                      entry.expiresAt().map(Instant::toEpochMilli).orElse(null))
                  .returningResult(ESSENTIALS_MODERATION_LOG.ID)
                  .fetchOne(ESSENTIALS_MODERATION_LOG.ID);
          if (entry.action() == ModerationAction.WARN) {
            dsl.insertInto(ESSENTIALS_WARNING_DELIVERIES)
                .set(ESSENTIALS_WARNING_DELIVERIES.LOG_ID, id)
                .set(ESSENTIALS_WARNING_DELIVERIES.TARGET, entry.target().toString())
                .execute();
          }
          return true;
        })
        .thenAccept(done -> {});
  }

  @Override
  public CompletableFuture<List<AuditEntry>> all() {
    return database.read(dsl ->
        dsl.selectFrom(ESSENTIALS_MODERATION_LOG)
            .orderBy(ESSENTIALS_MODERATION_LOG.ID)
            .fetch(JooqModerationLogStore::toEntry));
  }

  @Override
  public CompletableFuture<List<LoggedEntry>> history(UUID target, int limit) {
    return database.read(dsl ->
        dsl.select(ESSENTIALS_MODERATION_LOG.fields())
            .select(ESSENTIALS_WARNING_DELIVERIES.DELIVERED_AT)
            .from(ESSENTIALS_MODERATION_LOG)
            .leftJoin(ESSENTIALS_WARNING_DELIVERIES)
            .on(ESSENTIALS_WARNING_DELIVERIES.LOG_ID.eq(ESSENTIALS_MODERATION_LOG.ID))
            .where(ESSENTIALS_MODERATION_LOG.TARGET.eq(target.toString()))
            .orderBy(ESSENTIALS_MODERATION_LOG.ID.desc())
            .limit(limit)
            .fetch(row ->
                new LoggedEntry(
                    toEntry(row.into(ESSENTIALS_MODERATION_LOG)),
                    Optional.ofNullable(row.get(ESSENTIALS_WARNING_DELIVERIES.DELIVERED_AT))
                        .map(Instant::ofEpochMilli))));
  }

  @Override
  public CompletableFuture<List<AuditEntry>> sanctions(UUID target, int limit) {
    return database.read(dsl ->
        dsl.selectFrom(ESSENTIALS_MODERATION_LOG)
            .where(ESSENTIALS_MODERATION_LOG.TARGET.eq(target.toString()))
            .and(ESSENTIALS_MODERATION_LOG.ACTION.ne(WARN))
            .orderBy(ESSENTIALS_MODERATION_LOG.ID.desc())
            .limit(limit)
            .fetch(JooqModerationLogStore::toEntry));
  }

  @Override
  public CompletableFuture<List<PendingWarning>> claimWarnings(UUID target, Instant at) {
    return database.write(dsl -> {
      var pending =
          dsl.select(
                  ESSENTIALS_MODERATION_LOG.ID,
                  ESSENTIALS_MODERATION_LOG.ACTOR,
                  ESSENTIALS_MODERATION_LOG.ACTOR_NAME,
                  ESSENTIALS_MODERATION_LOG.REASON,
                  ESSENTIALS_MODERATION_LOG.AT)
              .from(ESSENTIALS_WARNING_DELIVERIES)
              .join(ESSENTIALS_MODERATION_LOG)
              .on(ESSENTIALS_MODERATION_LOG.ID.eq(ESSENTIALS_WARNING_DELIVERIES.LOG_ID))
              .where(ESSENTIALS_WARNING_DELIVERIES.TARGET.eq(target.toString()))
              .and(ESSENTIALS_WARNING_DELIVERIES.DELIVERED_AT.isNull())
              .orderBy(ESSENTIALS_MODERATION_LOG.ID)
              .fetch(JooqModerationLogStore::toWarning);
      if (!pending.isEmpty()) {
        dsl.update(ESSENTIALS_WARNING_DELIVERIES)
            .set(ESSENTIALS_WARNING_DELIVERIES.DELIVERED_AT, at.toEpochMilli())
            .where(
                ESSENTIALS_WARNING_DELIVERIES.LOG_ID.in(
                    pending.stream().map(PendingWarning::id).toList()))
            .execute();
      }
      return pending;
    });
  }

  @Override
  public CompletableFuture<Void> releaseWarnings(List<PendingWarning> warnings) {
    return database
        .write(dsl ->
            dsl.update(ESSENTIALS_WARNING_DELIVERIES)
                .setNull(ESSENTIALS_WARNING_DELIVERIES.DELIVERED_AT)
                .where(
                    ESSENTIALS_WARNING_DELIVERIES.LOG_ID.in(
                        warnings.stream().map(PendingWarning::id).toList()))
                .execute())
        .thenAccept(updated -> {});
  }

  private static PendingWarning toWarning(Record row) {
    return new PendingWarning(
        row.get(ESSENTIALS_MODERATION_LOG.ID),
        actor(
            row.get(ESSENTIALS_MODERATION_LOG.ACTOR),
            row.get(ESSENTIALS_MODERATION_LOG.ACTOR_NAME)),
        row.get(ESSENTIALS_MODERATION_LOG.REASON),
        Instant.ofEpochMilli(row.get(ESSENTIALS_MODERATION_LOG.AT)));
  }

  private static AuditEntry toEntry(EssentialsModerationLogRecord row) {
    return new AuditEntry(
        UUID.fromString(row.getTarget()),
        ModerationAction.fromId(row.getAction()),
        actor(row.getActor(), row.getActorName()),
        row.getReason(),
        Instant.ofEpochMilli(row.getAt()),
        Optional.ofNullable(row.getExpiresAt()).map(Instant::ofEpochMilli));
  }

  private static Actor actor(@Nullable String uuid, String name) {
    return new Actor(Optional.ofNullable(uuid).map(UUID::fromString), name);
  }
}
