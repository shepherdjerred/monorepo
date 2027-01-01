package com.shepherdjerred.thestorm.mechanics.adapter.db;

import static com.shepherdjerred.thestorm.mechanics.adapter.db.generated.Tables.MECHANICS_STARGATE_GATE;

import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import java.util.List;
import java.util.UUID;

/**
 * The gates of a replaced world. They are stored under the id of the world they stood in, and the
 * new world has another id, so every gate whose world is not loaded goes. Networks and their
 * members stay.
 */
public final class ReplacedWorldGates {
  private ReplacedWorldGates() {}

  /** Clears gates outside the {@code loaded} worlds. */
  public static ReplacedWorldData.Data outside(List<UUID> loaded) {
    var ids = loaded.stream().map(UUID::toString).toList();
    return (sql, world) ->
        sql.deleteFrom(MECHANICS_STARGATE_GATE)
            .where(MECHANICS_STARGATE_GATE.WORLD_ID.notIn(ids))
            .execute();
  }
}
