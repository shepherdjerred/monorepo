package com.shepherdjerred.thestorm.mechanics.adapter.db;

import static com.shepherdjerred.thestorm.mechanics.adapter.db.generated.Tables.MECHANICS_STARGATE_GATE;
import static com.shepherdjerred.thestorm.mechanics.adapter.db.generated.Tables.MECHANICS_STARGATE_NETWORK;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.max;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead;
import java.time.Instant;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;
import org.jspecify.annotations.Nullable;

/** SQLite analytics queries over Stargate networks and gates. */
public final class JooqStargateStatsRead implements StargateStatsRead {

  private static final String TOWN_KIND = "town";

  private final StormDatabase database;

  public JooqStargateStatsRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<NetworkSummary>> networks() {
    return database.read(JooqStargateStatsRead::readNetworks);
  }

  @Override
  public CompletableFuture<Integer> playerGateCount(UUID owner) {
    var ownerId = owner.toString();
    return database.read(dsl ->
        dsl.fetchCount(MECHANICS_STARGATE_GATE, MECHANICS_STARGATE_GATE.OWNER_ID.eq(ownerId)));
  }

  @Override
  public CompletableFuture<Map<UUID, Integer>> townGateCounts() {
    return database.read(JooqStargateStatsRead::readTownGateCounts);
  }

  private static List<NetworkSummary> readNetworks(DSLContext dsl) {
    var gateCount = count(MECHANICS_STARGATE_GATE.ID);
    var newest = max(MECHANICS_STARGATE_GATE.BUILT_AT);
    var networks =
        dsl.select(
                MECHANICS_STARGATE_NETWORK.ID,
                MECHANICS_STARGATE_NETWORK.NAME,
                MECHANICS_STARGATE_NETWORK.KIND,
                MECHANICS_STARGATE_NETWORK.OWNER_ID,
                MECHANICS_STARGATE_NETWORK.TOWN_ID,
                MECHANICS_STARGATE_GATE.OWNER_ID,
                gateCount,
                newest)
            .from(MECHANICS_STARGATE_NETWORK)
            .leftJoin(MECHANICS_STARGATE_GATE)
            .on(MECHANICS_STARGATE_GATE.NETWORK_ID.eq(MECHANICS_STARGATE_NETWORK.ID))
            .groupBy(MECHANICS_STARGATE_NETWORK.ID, MECHANICS_STARGATE_GATE.OWNER_ID)
            .orderBy(
                MECHANICS_STARGATE_NETWORK.NAME_KEY.asc(), MECHANICS_STARGATE_GATE.OWNER_ID.asc())
            .fetchGroups(MECHANICS_STARGATE_NETWORK.ID);
    return networks.values().stream()
        .map(owners -> {
          var network = owners.getFirst();
          return new NetworkSummary(
              network.value2(),
              network.value3(),
              parseUuid(network.value4()),
              parseUuid(network.value5()),
              owners.stream()
                  .filter(owner -> owner.value6() != null)
                  .map(owner ->
                      new GateOwner(
                          UUID.fromString(requireColumn(owner.value6())),
                          owner.value7(),
                          owner.value8() == null ? null : Instant.ofEpochMilli(owner.value8())))
                  .toList());
        })
        .sorted(Comparator.comparingInt(NetworkSummary::gateCount).reversed())
        .toList();
  }

  private static Map<UUID, Integer> readTownGateCounts(DSLContext dsl) {
    var gateCount = count(MECHANICS_STARGATE_GATE.ID);
    var rows =
        dsl.select(MECHANICS_STARGATE_NETWORK.TOWN_ID, gateCount)
            .from(MECHANICS_STARGATE_GATE)
            .join(MECHANICS_STARGATE_NETWORK)
            .on(MECHANICS_STARGATE_GATE.NETWORK_ID.eq(MECHANICS_STARGATE_NETWORK.ID))
            .where(
                MECHANICS_STARGATE_NETWORK.KIND.eq(TOWN_KIND),
                MECHANICS_STARGATE_NETWORK.TOWN_ID.isNotNull())
            .groupBy(MECHANICS_STARGATE_NETWORK.TOWN_ID)
            .fetch();
    var counts = new LinkedHashMap<UUID, Integer>(rows.size());
    for (var row : rows) {
      counts.put(UUID.fromString(requireColumn(row.value1())), row.value2());
    }
    return Map.copyOf(counts);
  }

  private static @Nullable UUID parseUuid(@Nullable String value) {
    return value == null ? null : UUID.fromString(value);
  }

  private static <T> T requireColumn(@Nullable T value) {
    if (value == null) {
      throw new IllegalStateException("a column the schema requires is NULL");
    }
    return value;
  }
}
