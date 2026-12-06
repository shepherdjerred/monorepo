package com.shepherdjerred.thestorm.qol.adapter.db;

import static com.shepherdjerred.thestorm.qol.adapter.db.generated.Tables.QOL_BANK;
import static com.shepherdjerred.thestorm.qol.adapter.db.generated.Tables.QOL_GRAVES;
import static com.shepherdjerred.thestorm.qol.adapter.db.generated.Tables.QOL_GRAVE_CREATIONS;
import static com.shepherdjerred.thestorm.qol.adapter.db.generated.Tables.QOL_GRAVE_EXPIRIES;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.qol.app.QolStatsRead;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;

/** {@link QolStatsRead} over the qol SQLite tables. */
public final class JooqQolStatsRead implements QolStatsRead {

  private final StormDatabase database;

  public JooqQolStatsRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<PlayerQolSummary> playerSummary(UUID player) {
    return database.read(dsl -> readSummary(dsl, player.toString()));
  }

  private static PlayerQolSummary readSummary(DSLContext dsl, String id) {
    var gravesCreated = dsl.fetchCount(QOL_GRAVE_CREATIONS, QOL_GRAVE_CREATIONS.OWNER.eq(id));
    var gravesRecovered =
        dsl.fetchCount(
            QOL_GRAVE_CREATIONS,
            QOL_GRAVE_CREATIONS
                .OWNER
                .eq(id)
                .and(
                    DSL.notExists(
                        DSL.selectOne()
                            .from(QOL_GRAVES)
                            .where(QOL_GRAVES.ID.eq(QOL_GRAVE_CREATIONS.ID)))));
    var ownerGraves = dsl.select(QOL_GRAVES.ID).from(QOL_GRAVES).where(QOL_GRAVES.OWNER.eq(id));
    var gravesExpired =
        dsl.fetchCount(QOL_GRAVE_EXPIRIES, QOL_GRAVE_EXPIRIES.GRAVE.in(ownerGraves));
    var depositBanksCount = dsl.fetchCount(QOL_BANK, QOL_BANK.OWNER.eq(id));
    return new PlayerQolSummary(gravesCreated, gravesRecovered, gravesExpired, depositBanksCount);
  }
}
