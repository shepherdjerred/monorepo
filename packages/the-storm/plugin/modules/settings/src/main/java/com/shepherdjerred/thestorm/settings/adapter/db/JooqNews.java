package com.shepherdjerred.thestorm.settings.adapter.db;

import static com.shepherdjerred.thestorm.settings.adapter.db.generated.Tables.SETTINGS_NEWS;
import static com.shepherdjerred.thestorm.settings.adapter.db.generated.Tables.SETTINGS_PREFERENCES;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.settings.app.News;
import com.shepherdjerred.thestorm.settings.app.News.Mode;
import com.shepherdjerred.thestorm.settings.app.News.Section;
import com.shepherdjerred.thestorm.settings.app.NewsStore;
import java.time.Instant;
import java.util.EnumMap;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

public record JooqNews(StormDatabase database) implements NewsStore {
  @Override
  public CompletableFuture<Void> publish(List<News> news) {
    return database
        .write(sql -> {
          for (var entry : news) {
            insert(sql, entry);
          }
          return true;
        })
        .thenAccept(ignored -> {});
  }

  static void insert(org.jooq.DSLContext sql, News entry) {
    sql.insertInto(SETTINGS_NEWS)
        .set(SETTINGS_NEWS.RECIPIENT, entry.recipient().toString())
        .set(SETTINGS_NEWS.SECTION, entry.section().name())
        .set(SETTINGS_NEWS.ACTOR, entry.actor().toString())
        .set(SETTINGS_NEWS.TOWN, entry.town().map(UUID::toString).orElse(""))
        .set(SETTINGS_NEWS.MANAGERS, entry.managers() ? 1 : 0)
        .set(SETTINGS_NEWS.IMPORTANT, entry.important() ? 1 : 0)
        .set(SETTINGS_NEWS.MANDATORY, entry.mandatory() ? 1 : 0)
        .set(SETTINGS_NEWS.PENDING_REQUEST, entry.pendingRequest() ? 1 : 0)
        .set(SETTINGS_NEWS.DETAIL, entry.detail())
        .set(SETTINGS_NEWS.NATION, entry.message().nation().map(UUID::toString).orElse(""))
        .set(SETTINGS_NEWS.OCCURRED_AT, entry.when().toEpochMilli())
        .execute();
  }

  @Override
  public CompletableFuture<News.Inbox> inbox(UUID viewer) {
    return database.read(sql -> {
      var preferences = new EnumMap<Section, News.Preference>(Section.class);
      sql.selectFrom(SETTINGS_PREFERENCES)
          .where(SETTINGS_PREFERENCES.PLAYER.eq(viewer.toString()))
          .forEach(row ->
              preferences.put(
                  Section.valueOf(row.getSection()),
                  new News.Preference(Mode.valueOf(row.getMode()), row.getSeen())));
      var latest =
          sql.select(org.jooq.impl.DSL.max(SETTINGS_NEWS.SEQUENCE))
              .from(SETTINGS_NEWS)
              .where(SETTINGS_NEWS.RECIPIENT.eq(News.EVERYONE.toString()));
      var recent =
          sql.select(SETTINGS_NEWS.SEQUENCE)
              .from(SETTINGS_NEWS)
              .where(SETTINGS_NEWS.RECIPIENT.eq(viewer.toString()))
              .orderBy(SETTINGS_NEWS.SEQUENCE.desc())
              .limit(100);
      var required =
          SETTINGS_NEWS
              .RECIPIENT
              .eq(viewer.toString())
              .and(SETTINGS_NEWS.MANDATORY.eq(1))
              .and(SETTINGS_NEWS.DELIVERED.eq(0))
              .and(
                  SETTINGS_NEWS.SEQUENCE.gt(
                      preferences.getOrDefault(Section.ACCESS, News.Preference.DEFAULT).seen()));
      var items =
          sql.selectFrom(SETTINGS_NEWS)
              .where(
                  SETTINGS_NEWS
                      .SEQUENCE
                      .eq(latest)
                      .or(SETTINGS_NEWS.SEQUENCE.in(recent))
                      .or(required))
              .orderBy(SETTINGS_NEWS.SEQUENCE.desc())
              .fetch(row ->
                  new News(
                      row.getSequence(),
                      new News.Audience(
                          UUID.fromString(row.getRecipient()),
                          Optional.of(row.getTown())
                              .filter(text -> !text.isEmpty())
                              .map(UUID::fromString),
                          row.getManagers() == 1,
                          row.getDelivered() == 1),
                      new News.Delivery(
                          Section.valueOf(row.getSection()),
                          row.getImportant() == 1,
                          row.getMandatory() == 1,
                          row.getPendingRequest() == 1),
                      new News.Message(
                          UUID.fromString(row.getActor()),
                          row.getDetail(),
                          Instant.ofEpochMilli(row.getOccurredAt()),
                          Optional.of(row.getNation())
                              .filter(value -> !value.isEmpty())
                              .map(UUID::fromString))));
      return new News.Inbox(items, preferences);
    });
  }

  @Override
  public CompletableFuture<Void> mode(UUID viewer, Section section, Mode mode) {
    return database
        .write(sql ->
            sql.insertInto(SETTINGS_PREFERENCES)
                .set(SETTINGS_PREFERENCES.PLAYER, viewer.toString())
                .set(SETTINGS_PREFERENCES.SECTION, section.name())
                .set(SETTINGS_PREFERENCES.MODE, mode.name())
                .set(SETTINGS_PREFERENCES.SEEN, 0)
                .onConflict(SETTINGS_PREFERENCES.PLAYER, SETTINGS_PREFERENCES.SECTION)
                .doUpdate()
                .set(SETTINGS_PREFERENCES.MODE, mode.name())
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> seen(UUID viewer, List<News> delivered) {
    var cursors = News.cursors(delivered);
    return database
        .write(sql -> {
          cursors.forEach((section, sequence) ->
              sql.insertInto(SETTINGS_PREFERENCES)
                  .set(SETTINGS_PREFERENCES.PLAYER, viewer.toString())
                  .set(SETTINGS_PREFERENCES.SECTION, section.name())
                  .set(SETTINGS_PREFERENCES.MODE, Mode.LOGIN.name())
                  .set(SETTINGS_PREFERENCES.SEEN, sequence)
                  .onConflict(SETTINGS_PREFERENCES.PLAYER, SETTINGS_PREFERENCES.SECTION)
                  .doUpdate()
                  .set(SETTINGS_PREFERENCES.SEEN, sequence)
                  .where(SETTINGS_PREFERENCES.SEEN.lt(sequence))
                  .execute());
          return true;
        })
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> reset(UUID viewer) {
    var id = viewer.toString();
    return database
        .write(sql -> {
          sql.deleteFrom(SETTINGS_PREFERENCES).where(SETTINGS_PREFERENCES.PLAYER.eq(id)).execute();
          sql.deleteFrom(SETTINGS_NEWS)
              .where(SETTINGS_NEWS.RECIPIENT.eq(id).or(SETTINGS_NEWS.ACTOR.eq(id)))
              .execute();
          return true;
        })
        .thenAccept(ignored -> {});
  }
}
