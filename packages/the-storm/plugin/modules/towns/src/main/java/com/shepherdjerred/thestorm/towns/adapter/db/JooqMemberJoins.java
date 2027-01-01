package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_MEMBER;

import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import org.jooq.DSLContext;
import org.jspecify.annotations.Nullable;

/**
 * Join times on member rows. Saving a town rewrites its member rows, so the times of members who
 * stay are read first and put back. A member who leaves loses theirs with their row.
 */
final class JooqMemberJoins {
  private JooqMemberJoins() {}

  /** Every member of the town, with a null time for those who joined before recording began. */
  static Map<String, @Nullable Long> read(DSLContext dsl, String townId) {
    var joined = new HashMap<String, @Nullable Long>();
    for (var row :
        dsl.select(TOWNS_MEMBER.PLAYER_ID, TOWNS_MEMBER.JOINED_AT)
            .from(TOWNS_MEMBER)
            .where(TOWNS_MEMBER.TOWN_ID.eq(townId))
            .fetch()) {
      joined.put(row.value1(), row.value2());
    }
    return joined;
  }

  static void restore(DSLContext dsl, Map<String, @Nullable Long> joined) {
    joined.forEach((player, at) ->
        dsl.update(TOWNS_MEMBER)
            .set(TOWNS_MEMBER.JOINED_AT, at)
            .where(TOWNS_MEMBER.PLAYER_ID.eq(player))
            .execute());
  }

  /** Runs {@code save} and stamps whoever it added to the town. */
  static void stamping(DSLContext dsl, Town town, InstantSource time, Runnable save) {
    var id = town.id().toString();
    var before = read(dsl, id).keySet();
    save.run();
    stampNewcomers(dsl, id, before, time.instant());
  }

  /** Records {@code at} for every member of the town who was not one {@code before}. */
  static void stampNewcomers(DSLContext dsl, String townId, Set<String> before, Instant at) {
    dsl.update(TOWNS_MEMBER)
        .set(TOWNS_MEMBER.JOINED_AT, at.toEpochMilli())
        .where(TOWNS_MEMBER.TOWN_ID.eq(townId), TOWNS_MEMBER.PLAYER_ID.notIn(before))
        .execute();
  }
}
