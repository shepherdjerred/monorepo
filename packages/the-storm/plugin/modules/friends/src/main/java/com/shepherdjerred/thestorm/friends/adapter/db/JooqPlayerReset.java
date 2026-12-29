package com.shepherdjerred.thestorm.friends.adapter.db;

import static com.shepherdjerred.thestorm.friends.adapter.db.generated.Tables.FRIENDS_FRIENDSHIP;
import static com.shepherdjerred.thestorm.friends.adapter.db.generated.Tables.FRIENDS_REQUEST;
import static com.shepherdjerred.thestorm.friends.adapter.db.generated.Tables.FRIENDS_SETTING;
import static com.shepherdjerred.thestorm.friends.adapter.db.generated.Tables.FRIENDS_SUGGESTION;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Every friendship, request (sent or received) and setting belonging to one account. */
public final class JooqPlayerReset {

  private final StormDatabase database;

  public JooqPlayerReset(StormDatabase database) {
    this.database = database;
  }

  public CompletableFuture<Void> reset(UUID player) {
    var id = player.toString();
    return database
        .write(dsl -> {
          dsl.deleteFrom(FRIENDS_FRIENDSHIP)
              .where(FRIENDS_FRIENDSHIP.PLAYER_LOW.eq(id).or(FRIENDS_FRIENDSHIP.PLAYER_HIGH.eq(id)))
              .execute();
          dsl.deleteFrom(FRIENDS_REQUEST)
              .where(FRIENDS_REQUEST.SENDER.eq(id).or(FRIENDS_REQUEST.RECIPIENT.eq(id)))
              .execute();
          dsl.deleteFrom(FRIENDS_SETTING).where(FRIENDS_SETTING.PLAYER.eq(id)).execute();
          dsl.deleteFrom(FRIENDS_SUGGESTION)
              .where(FRIENDS_SUGGESTION.ACTOR.eq(id).or(FRIENDS_SUGGESTION.OTHER.eq(id)))
              .execute();
          return true;
        })
        .thenAccept(ignored -> {});
  }
}
