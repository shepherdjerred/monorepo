package com.shepherdjerred.thestorm.spells.adapter.db;

import static com.shepherdjerred.thestorm.spells.adapter.db.generated.Tables.SPELLS_MARK;
import static com.shepherdjerred.thestorm.spells.adapter.db.generated.Tables.SPELLS_TEMPORARY_BLOCK;

import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import org.bukkit.NamespacedKey;
import org.jooq.DSLContext;

/** Marks in a world that has been replaced, and blocks a spell would still have put back there. */
public final class ReplacedWorldSpells {
  private ReplacedWorldSpells() {}

  /** Deletes what is saved about {@code old}, by its key, and returns how many rows there were. */
  public static int clear(DSLContext sql, ReplacedWorldData.Replaced old) {
    var key = NamespacedKey.minecraft(old.name()).asString();
    return sql.deleteFrom(SPELLS_MARK).where(SPELLS_MARK.WORLD.eq(key)).execute()
        + sql.deleteFrom(SPELLS_TEMPORARY_BLOCK)
            .where(SPELLS_TEMPORARY_BLOCK.WORLD.eq(key))
            .execute();
  }
}
