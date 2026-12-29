package com.shepherdjerred.thestorm.settings.adapter.db;

import static com.shepherdjerred.thestorm.settings.adapter.db.generated.Tables.SETTINGS_NEWS;
import static com.shepherdjerred.thestorm.settings.adapter.db.generated.Tables.SETTINGS_RECEIPT;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Area;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Operation;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Approval;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Grant;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.History;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Journal;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Outcome;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Receipt;
import com.shepherdjerred.thestorm.settings.app.News;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

public record JooqSupport(
    StormDatabase database,
    java.util.concurrent.Executor main,
    java.util.function.BiPredicate<UUID, String> deliver)
    implements Journal {
  public JooqSupport(StormDatabase database) {
    this(database, Runnable::run, (owner, detail) -> false);
  }

  @Override
  public CompletableFuture<Void> start(Receipt receipt) {
    var change = receipt.snapshot();
    var request = receipt.request();
    var target = change.target();
    return database
        .write(sql ->
            sql.insertInto(SETTINGS_RECEIPT)
                .set(SETTINGS_RECEIPT.RECEIPT, receipt.id().toString())
                .set(SETTINGS_RECEIPT.ACTOR, request.actor().toString())
                .set(SETTINGS_RECEIPT.OWNER, target.owner().toString())
                .set(SETTINGS_RECEIPT.TARGET, target.other().toString())
                .set(SETTINGS_RECEIPT.AREA, target.area().name())
                .set(SETTINGS_RECEIPT.SCOPE, change.place())
                .set(SETTINGS_RECEIPT.BEFORE_VALUE, change.before())
                .set(SETTINGS_RECEIPT.AFTER_VALUE, change.after())
                .set(SETTINGS_RECEIPT.REASON, request.reason())
                .set(SETTINGS_RECEIPT.OPERATION, request.operation().name())
                .set(SETTINGS_RECEIPT.OUTCOME, Outcome.PENDING.name())
                .set(SETTINGS_RECEIPT.RECORDED, receipt.when().toEpochMilli())
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> finish(Receipt receipt, Outcome result) {
    var target = receipt.snapshot().target();
    var detail =
        SettingsCopy.recapAccessReceipt(
            target.area().name().toLowerCase(Locale.ROOT), receipt.id().toString());
    return database
        .write(sql -> {
          int count =
              sql.update(SETTINGS_RECEIPT)
                  .set(SETTINGS_RECEIPT.OUTCOME, result.name())
                  .where(SETTINGS_RECEIPT.RECEIPT.eq(receipt.id().toString()))
                  .and(SETTINGS_RECEIPT.OUTCOME.eq(Outcome.PENDING.name()))
                  .execute();
          if (count != 1) throw new IllegalStateException("Expected one pending receipt");
          if (result == Outcome.SAVED) {

            JooqNews.insert(
                sql,
                new News(
                    0,
                    new News.Audience(target.owner(), Optional.empty(), false),
                    new News.Delivery(News.Section.ACCESS, true, true, false),
                    new News.Message(receipt.request().actor(), detail, receipt.when())));
          }
          return count;
        })
        .thenComposeAsync(
            ignored -> {
              if (result != Outcome.SAVED || !deliver.test(target.owner(), detail))
                return CompletableFuture.completedFuture(null);
              return database
                  .write(sql ->
                      sql.update(SETTINGS_NEWS)
                          .set(SETTINGS_NEWS.DELIVERED, 1)
                          .where(SETTINGS_NEWS.RECIPIENT.eq(target.owner().toString()))
                          .and(SETTINGS_NEWS.DETAIL.eq(detail))
                          .and(SETTINGS_NEWS.MANDATORY.eq(1))
                          .execute())
                  .thenAccept(done -> {});
            },
            main);
  }

  @Override
  public CompletableFuture<List<History>> history(UUID owner, Area area) {
    return database.read(sql ->
        sql.selectFrom(SETTINGS_RECEIPT)
            .where(SETTINGS_RECEIPT.OWNER.eq(owner.toString()))
            .and(SETTINGS_RECEIPT.AREA.eq(area.name()))
            .orderBy(SETTINGS_RECEIPT.RECORDED.desc())
            .limit(30)
            .fetch(row ->
                new History(
                    UUID.fromString(row.getReceipt()),
                    new Approval(
                        UUID.fromString(row.getActor()),
                        row.getReason(),
                        Operation.valueOf(row.getOperation()),
                        Instant.ofEpochMilli(row.getRecorded())),
                    new Grant(
                        UUID.fromString(row.getTarget()),
                        row.getScope(),
                        row.getBeforeValue(),
                        row.getAfterValue()),
                    Outcome.valueOf(row.getOutcome()))));
  }
}
