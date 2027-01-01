package com.shepherdjerred.thestorm.snd.adapter.db;

import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_DAILY_EARNINGS;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_KIT_OWNED;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_KIT_PURCHASE;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH_EVENT;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH_PLAYER;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_PLAYER_KIT_STATS;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_PLAYER_PREFS;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_PLAYER_STATS;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_SNAPSHOTS;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_STREAK_PREFS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotOwnership;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** RWF snapshots, history, statistics, purchases and preferences for one account. */
public final class JooqPlayerReset {

  private final StormDatabase database;

  public JooqPlayerReset(StormDatabase database) {
    this.database = database;
  }

  public CompletableFuture<Void> reset(UUID player) {
    var id = player.toString();
    return SnapshotOwnership.reset(
        database,
        player,
        "snd",
        dsl -> {
          dsl.deleteFrom(SND_SNAPSHOTS).where(SND_SNAPSHOTS.PLAYER.eq(id)).execute();
          dsl.deleteFrom(SND_MATCH_PLAYER).where(SND_MATCH_PLAYER.PLAYER.eq(id)).execute();
          dsl.deleteFrom(SND_MATCH_EVENT)
              .where(SND_MATCH_EVENT.ACTOR.eq(id).or(SND_MATCH_EVENT.TARGET.eq(id)))
              .execute();
          dsl.deleteFrom(SND_PLAYER_STATS).where(SND_PLAYER_STATS.PLAYER.eq(id)).execute();
          dsl.deleteFrom(SND_PLAYER_KIT_STATS).where(SND_PLAYER_KIT_STATS.PLAYER.eq(id)).execute();
          dsl.deleteFrom(SND_PLAYER_PREFS).where(SND_PLAYER_PREFS.PLAYER.eq(id)).execute();
          dsl.deleteFrom(SND_STREAK_PREFS).where(SND_STREAK_PREFS.PLAYER.eq(id)).execute();
          dsl.deleteFrom(SND_DAILY_EARNINGS).where(SND_DAILY_EARNINGS.PLAYER.eq(id)).execute();
          dsl.deleteFrom(SND_KIT_OWNED).where(SND_KIT_OWNED.PLAYER.eq(id)).execute();
          dsl.deleteFrom(SND_KIT_PURCHASE).where(SND_KIT_PURCHASE.PLAYER.eq(id)).execute();
        });
  }
}
