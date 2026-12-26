package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_TOWN;

import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import org.jooq.Field;
import org.jooq.Param;
import org.jooq.impl.DSL;

/** A town's stored values, shared by founding it and saving it. */
final class TownColumns {

  private TownColumns() {}

  /** What a save may change; its id and founding time never do. */
  static Map<Field<?>, Object> of(Town town) {
    var columns = new HashMap<Field<?>, Object>();
    columns.put(TOWNS_TOWN.NAME, town.name());
    columns.put(TOWNS_TOWN.GOVERNOR_LEVEL, town.governorLevel());
    columns.put(TOWNS_TOWN.KIND, town.kind().name());
    columns.put(TOWNS_TOWN.HISTORICAL_CUSTODY, town.historicalCustody() ? 1 : 0);
    columns.put(TOWNS_TOWN.LAST_ACTIVE_AT, millis(town.lastActive()));
    columns.put(TOWNS_TOWN.ACTIVE_DAYS, town.activeDays());
    columns.put(TOWNS_TOWN.EXPIRY_WARNED, town.expiryWarned() ? 1 : 0);
    columns.put(TOWNS_TOWN.AUTO_CLAIM, town.autoClaim() ? 1 : 0);
    columns.put(TOWNS_TOWN.BONUS_CHUNKS, town.grants().bonusChunks());
    columns.put(TOWNS_TOWN.KEPT_UNTIL_AT, millis(town.grants().keptUntil()));
    return columns;
  }

  private static Param<Long> millis(Optional<Instant> at) {
    return DSL.val(at.map(Instant::toEpochMilli).orElse(null), Long.class);
  }
}
