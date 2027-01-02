package com.shepherdjerred.thestorm.essentials.adapter.db;

import static com.shepherdjerred.thestorm.essentials.adapter.db.generated.Tables.ESSENTIALS_BACK_HISTORY;
import static com.shepherdjerred.thestorm.essentials.adapter.db.generated.Tables.ESSENTIALS_HOMES;
import static com.shepherdjerred.thestorm.essentials.adapter.db.generated.Tables.ESSENTIALS_WARPS;

import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import org.jooq.DSLContext;

/** The homes, bed homes, warps and {@code /back} positions in a world that has been replaced. */
public final class ReplacedWorldPlaces {
  private ReplacedWorldPlaces() {}

  /** Deletes every saved place in {@code old}, by its name, and returns how many there were. */
  public static int clear(DSLContext sql, ReplacedWorldData.Replaced old) {
    var world = old.name();
    return sql.deleteFrom(ESSENTIALS_HOMES).where(ESSENTIALS_HOMES.WORLD.eq(world)).execute()
        + sql.deleteFrom(ESSENTIALS_WARPS).where(ESSENTIALS_WARPS.WORLD.eq(world)).execute()
        + sql.deleteFrom(ESSENTIALS_BACK_HISTORY)
            .where(ESSENTIALS_BACK_HISTORY.WORLD.eq(world))
            .execute();
  }
}
