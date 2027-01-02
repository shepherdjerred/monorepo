package com.shepherdjerred.thestorm.mechanics.adapter.db;

import static com.shepherdjerred.thestorm.mechanics.adapter.db.generated.Tables.MECHANICS_STARGATE_GATE;

import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import org.jooq.DSLContext;

/**
 * The gates of a replaced world. They are stored under the id of the world they stood in, so they
 * are cleared only when that id is known. Networks and their members stay.
 */
public final class ReplacedWorldGates {
  private ReplacedWorldGates() {}

  /** Deletes the gates that stood in {@code old}, and returns how many there were. */
  public static int clear(DSLContext sql, ReplacedWorldData.Replaced old) {
    return old.id()
        .map(id ->
            sql.deleteFrom(MECHANICS_STARGATE_GATE)
                .where(MECHANICS_STARGATE_GATE.WORLD_ID.eq(id.toString()))
                .execute())
        .orElse(0);
  }
}
