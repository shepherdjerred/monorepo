package com.shepherdjerred.thestorm.friends.adapter.db;

import static com.shepherdjerred.thestorm.friends.adapter.db.generated.Tables.FRIENDS_FRIENDSHIP;
import static com.shepherdjerred.thestorm.friends.adapter.db.generated.Tables.FRIENDS_REQUEST;
import static com.shepherdjerred.thestorm.friends.adapter.db.generated.Tables.FRIENDS_SETTING;
import static com.shepherdjerred.thestorm.friends.adapter.db.generated.Tables.FRIENDS_SUGGESTION;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.friends.app.FriendsSnapshot;
import com.shepherdjerred.thestorm.friends.app.FriendsStore;
import com.shepherdjerred.thestorm.friends.app.Suggestion;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendPair;
import com.shepherdjerred.thestorm.friends.domain.FriendRequest;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import com.shepherdjerred.thestorm.friends.domain.Friendship;
import java.time.Instant;
import java.util.HashMap;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** Friendships, requests and settings in the module's own tables. */
public final class JooqFriendsStore implements FriendsStore {

  private final StormDatabase database;

  public JooqFriendsStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<FriendsSnapshot> loadAll() {
    return database.read(dsl -> {
      var friendships =
          dsl.selectFrom(FRIENDS_FRIENDSHIP)
              .fetch(row ->
                  new Friendship(
                      new FriendPair(
                          UUID.fromString(row.getPlayerLow()),
                          UUID.fromString(row.getPlayerHigh())),
                      Instant.ofEpochMilli(row.getSince()),
                      row.getLowConsent(),
                      row.getHighConsent()));
      var requests =
          dsl.selectFrom(FRIENDS_REQUEST)
              .fetch(row ->
                  new FriendRequest(
                      UUID.fromString(row.getSender()),
                      UUID.fromString(row.getRecipient()),
                      Instant.ofEpochMilli(row.getSentAt()),
                      row.getConsent()));
      var settings = new HashMap<UUID, FriendSettings>();
      dsl.selectFrom(FRIENDS_SETTING)
          .forEach(row ->
              settings.put(
                  UUID.fromString(row.getPlayer()),
                  new FriendSettings(
                      row.getNotifyOnline() == 1,
                      row.getTpaAuto() == 1,
                      row.getSuggestions() == 1)));
      var tips =
          dsl.selectFrom(FRIENDS_SUGGESTION)
              .fetch(row ->
                  new Suggestion(
                      UUID.fromString(row.getActor()),
                      UUID.fromString(row.getOther()),
                      Instant.ofEpochMilli(row.getShownAt()),
                      row.getDismissed() == 1));
      return new FriendsSnapshot(friendships, requests, settings, tips);
    });
  }

  @Override
  public CompletableFuture<Void> save(FriendChange change) {
    return database
        .write(dsl -> {
          switch (change) {
            case FriendChange.Requested(var request) ->
                dsl.insertInto(FRIENDS_REQUEST)
                    .set(FRIENDS_REQUEST.SENDER, request.sender().toString())
                    .set(FRIENDS_REQUEST.RECIPIENT, request.recipient().toString())
                    .set(FRIENDS_REQUEST.SENT_AT, request.sentAt().toEpochMilli())
                    .set(FRIENDS_REQUEST.CONSENT, request.consent())
                    .onConflict(FRIENDS_REQUEST.SENDER, FRIENDS_REQUEST.RECIPIENT)
                    .doUpdate()
                    .set(FRIENDS_REQUEST.SENT_AT, request.sentAt().toEpochMilli())
                    .set(FRIENDS_REQUEST.CONSENT, request.consent())
                    .execute();
            case FriendChange.Befriended(var friendship) -> {
              var pair = friendship.pair();
              deleteRequest(dsl, pair.low(), pair.high());
              deleteRequest(dsl, pair.high(), pair.low());
              dsl.insertInto(FRIENDS_FRIENDSHIP)
                  .set(FRIENDS_FRIENDSHIP.PLAYER_LOW, pair.low().toString())
                  .set(FRIENDS_FRIENDSHIP.PLAYER_HIGH, pair.high().toString())
                  .set(FRIENDS_FRIENDSHIP.SINCE, friendship.since().toEpochMilli())
                  .set(FRIENDS_FRIENDSHIP.LOW_CONSENT, friendship.lowConsent())
                  .set(FRIENDS_FRIENDSHIP.HIGH_CONSENT, friendship.highConsent())
                  .execute();
            }
            case FriendChange.Declined(var sender, var recipient) -> {
              deleteRequest(dsl, sender, recipient);
              saveTip(dsl, Suggestion.declined(sender, recipient));
            }
            case FriendChange.Withdrawn(var sender, var recipient) ->
                deleteRequest(dsl, sender, recipient);
            case FriendChange.Unfriended(var pair) ->
                dsl.deleteFrom(FRIENDS_FRIENDSHIP)
                    .where(FRIENDS_FRIENDSHIP.PLAYER_LOW.eq(pair.low().toString()))
                    .and(FRIENDS_FRIENDSHIP.PLAYER_HIGH.eq(pair.high().toString()))
                    .execute();
          }
          return true;
        })
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> saveSettings(UUID player, FriendSettings settings) {
    var notify = settings.notifyOnline() ? 1 : 0;
    var tpaAuto = settings.tpaAuto() ? 1 : 0;
    return database
        .write(dsl ->
            dsl.insertInto(FRIENDS_SETTING)
                .set(FRIENDS_SETTING.PLAYER, player.toString())
                .set(FRIENDS_SETTING.NOTIFY_ONLINE, notify)
                .set(FRIENDS_SETTING.TPA_AUTO, tpaAuto)
                .set(FRIENDS_SETTING.SUGGESTIONS, settings.suggestions() ? 1 : 0)
                .onConflict(FRIENDS_SETTING.PLAYER)
                .doUpdate()
                .set(FRIENDS_SETTING.NOTIFY_ONLINE, notify)
                .set(FRIENDS_SETTING.TPA_AUTO, tpaAuto)
                .set(FRIENDS_SETTING.SUGGESTIONS, settings.suggestions() ? 1 : 0)
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> saveSuggestion(Suggestion tip) {
    return database.write(dsl -> saveTip(dsl, tip)).thenAccept(ignored -> {});
  }

  private static int saveTip(DSLContext dsl, Suggestion tip) {
    var query =
        dsl.insertInto(FRIENDS_SUGGESTION)
            .set(FRIENDS_SUGGESTION.ACTOR, tip.actor().toString())
            .set(FRIENDS_SUGGESTION.OTHER, tip.other().toString())
            .set(FRIENDS_SUGGESTION.SHOWN_AT, tip.shown().toEpochMilli())
            .set(FRIENDS_SUGGESTION.DISMISSED, tip.dismissed() ? 1 : 0)
            .onConflict(FRIENDS_SUGGESTION.ACTOR, FRIENDS_SUGGESTION.OTHER)
            .doUpdate()
            .set(FRIENDS_SUGGESTION.DISMISSED, tip.dismissed() ? 1 : 0);
    if (!tip.dismissed())
      query = query.set(FRIENDS_SUGGESTION.SHOWN_AT, tip.shown().toEpochMilli());
    return query.execute();
  }

  private static void deleteRequest(DSLContext dsl, UUID sender, UUID recipient) {
    dsl.deleteFrom(FRIENDS_REQUEST)
        .where(FRIENDS_REQUEST.SENDER.eq(sender.toString()))
        .and(FRIENDS_REQUEST.RECIPIENT.eq(recipient.toString()))
        .execute();
  }
}
