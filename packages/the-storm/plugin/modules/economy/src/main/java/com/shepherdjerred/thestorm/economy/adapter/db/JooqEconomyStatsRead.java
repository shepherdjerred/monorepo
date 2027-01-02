package com.shepherdjerred.thestorm.economy.adapter.db;

import static com.shepherdjerred.thestorm.economy.adapter.db.generated.Tables.ECONOMY_ACCOUNT;
import static com.shepherdjerred.thestorm.economy.adapter.db.generated.Tables.ECONOMY_LEDGER;
import static com.shepherdjerred.thestorm.economy.adapter.db.generated.Tables.ECONOMY_PLAYER_SEEN;
import static org.jooq.impl.DSL.sum;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyStatsRead;
import com.shepherdjerred.thestorm.economy.domain.FlowReason;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;
import org.jspecify.annotations.Nullable;

/** SQLite analytics queries over the economy account and ledger tables. */
public final class JooqEconomyStatsRead implements EconomyStatsRead {

  private final StormDatabase database;

  public JooqEconomyStatsRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<RecordedName>> recordedNames() {
    return database.read(dsl ->
        dsl.select(
                ECONOMY_PLAYER_SEEN.PLAYER_ID,
                ECONOMY_PLAYER_SEEN.LAST_NAME,
                ECONOMY_PLAYER_SEEN.UPDATED_AT)
            .from(ECONOMY_PLAYER_SEEN)
            .where(ECONOMY_PLAYER_SEEN.LAST_NAME.isNotNull())
            .fetch(row -> {
              var updated = row.value3();
              return new RecordedName(
                  UUID.fromString(row.value1()),
                  row.value2(),
                  updated == null ? null : Instant.ofEpochMilli(updated));
            }));
  }

  @Override
  public CompletableFuture<List<ServerPayment>> serverPayments(
      String reasonPrefix, Instant since, long afterId, int limit) {
    return database.read(dsl ->
        dsl.select(
                ECONOMY_LEDGER.ID,
                ECONOMY_LEDGER.FROM_ID,
                ECONOMY_LEDGER.REASON,
                ECONOMY_LEDGER.AMOUNT,
                ECONOMY_LEDGER.AT)
            .from(ECONOMY_LEDGER)
            .where(
                ECONOMY_LEDGER.ID.gt(Math.toIntExact(afterId)),
                ECONOMY_LEDGER.FROM_KIND.eq(AccountKey.PLAYER),
                ECONOMY_LEDGER.TO_KIND.eq(AccountKey.SERVER),
                ECONOMY_LEDGER.CURRENCY.eq(CurrencyId.CRYSTALS.key()),
                ECONOMY_LEDGER.AT.ge(since.toEpochMilli()),
                ECONOMY_LEDGER.REASON.startsWith(reasonPrefix))
            .orderBy(ECONOMY_LEDGER.ID)
            .limit(limit)
            .fetch(row ->
                new ServerPayment(
                    row.value1(),
                    UUID.fromString(row.value2()),
                    row.value3(),
                    new Paid(row.value4(), Instant.ofEpochMilli(row.value5())))));
  }

  @Override
  public CompletableFuture<SupplySummary> supplySummary() {
    return database.read(JooqEconomyStatsRead::readSupplySummary);
  }

  @Override
  public CompletableFuture<List<DailyLedgerFlow>> dailyLedgerFlows(Instant capturedAt, int days) {
    if (days < 1) {
      throw new IllegalArgumentException("days must be positive");
    }
    var firstDay = capturedAt.truncatedTo(ChronoUnit.DAYS).minus(days - 1L, ChronoUnit.DAYS);
    return database.read(
        dsl -> readDailyLedgerFlows(dsl, firstDay.toEpochMilli(), capturedAt.toEpochMilli()));
  }

  @Override
  public CompletableFuture<Map<UUID, Long>> allTownTreasuries() {
    return database.read(JooqEconomyStatsRead::readTownTreasuries);
  }

  @Override
  public CompletableFuture<Set<UUID>> knownPlayers() {
    return database.read(JooqEconomyStatsRead::readKnownPlayers);
  }

  private static SupplySummary readSupplySummary(DSLContext dsl) {
    var totalBalance = sum(ECONOMY_ACCOUNT.BALANCE);
    var rows =
        dsl.select(ECONOMY_ACCOUNT.KIND, ECONOMY_ACCOUNT.CURRENCY, totalBalance)
            .from(ECONOMY_ACCOUNT)
            .groupBy(ECONOMY_ACCOUNT.KIND, ECONOMY_ACCOUNT.CURRENCY)
            .fetch();
    long playerCrystals = 0L;
    long townCrystals = 0L;
    long rwfCredits = 0L;
    for (var row : rows) {
      var kind = row.value1();
      var currency = row.value2();
      var amount = toLong(row.value3());
      if (CurrencyId.CRYSTALS.key().equals(currency)) {
        if (AccountKey.PLAYER.equals(kind)) {
          playerCrystals += amount;
        } else if (AccountKey.TOWN.equals(kind)) {
          townCrystals += amount;
        }
      } else if (CurrencyId.SND_CREDITS.key().equals(currency)) {
        rwfCredits += amount;
      }
    }
    return new SupplySummary(playerCrystals, townCrystals, rwfCredits);
  }

  private static List<DailyLedgerFlow> readDailyLedgerFlows(
      DSLContext dsl, long sinceMillis, long throughMillis) {
    var rows =
        dsl.select(
                ECONOMY_LEDGER.AT,
                ECONOMY_LEDGER.FROM_KIND,
                ECONOMY_LEDGER.TO_KIND,
                ECONOMY_LEDGER.AMOUNT,
                ECONOMY_LEDGER.REASON)
            .from(ECONOMY_LEDGER)
            .where(ECONOMY_LEDGER.AT.between(sinceMillis, throughMillis))
            .and(ECONOMY_LEDGER.CURRENCY.eq(CurrencyId.CRYSTALS.key()))
            .and(
                ECONOMY_LEDGER
                    .FROM_KIND
                    .eq(AccountKey.SERVER)
                    .or(ECONOMY_LEDGER.TO_KIND.eq(AccountKey.SERVER)))
            .fetch();
    var buckets = new TreeMap<FlowKey, FlowTotals>();
    for (var row : rows) {
      var day = Instant.ofEpochMilli(row.value1()).atZone(ZoneOffset.UTC).toLocalDate().toString();
      var key = new FlowKey(day, FlowReason.of(row.value5()).label());
      var totals = buckets.computeIfAbsent(key, ignored -> new FlowTotals());
      if (AccountKey.SERVER.equals(row.value2())) {
        totals.inflows += row.value4();
      } else if (AccountKey.SERVER.equals(row.value3())) {
        totals.outflows += row.value4();
      }
    }
    var result = new ArrayList<DailyLedgerFlow>(buckets.size());
    for (var entry : buckets.entrySet()) {
      var key = entry.getKey();
      var totals = entry.getValue();
      result.add(
          new DailyLedgerFlow(
              key.day(),
              key.reason(),
              totals.inflows,
              totals.outflows,
              totals.inflows - totals.outflows));
    }
    return List.copyOf(result);
  }

  private static Map<UUID, Long> readTownTreasuries(DSLContext dsl) {
    var rows =
        dsl.select(ECONOMY_ACCOUNT.ID, ECONOMY_ACCOUNT.BALANCE)
            .from(ECONOMY_ACCOUNT)
            .where(
                ECONOMY_ACCOUNT.KIND.eq(AccountKey.TOWN),
                ECONOMY_ACCOUNT.CURRENCY.eq(CurrencyId.CRYSTALS.key()))
            .fetch();
    var result = new LinkedHashMap<UUID, Long>();
    for (var row : rows) {
      result.put(UUID.fromString(row.value1()), row.value2());
    }
    return Map.copyOf(result);
  }

  private static Set<UUID> readKnownPlayers(DSLContext dsl) {
    var ids =
        dsl.selectDistinct(ECONOMY_ACCOUNT.ID)
            .from(ECONOMY_ACCOUNT)
            .where(ECONOMY_ACCOUNT.KIND.eq(AccountKey.PLAYER))
            .fetch(row -> UUID.fromString(row.value1()));
    return Set.copyOf(ids);
  }

  private static long toLong(@Nullable BigDecimal value) {
    return value == null ? 0L : value.longValueExact();
  }

  private record FlowKey(String day, String reason) implements Comparable<FlowKey> {

    private static final Comparator<FlowKey> ORDER =
        Comparator.comparing(FlowKey::day).thenComparing(FlowKey::reason);

    @Override
    public int compareTo(FlowKey other) {
      return ORDER.compare(this, other);
    }
  }

  private static final class FlowTotals {
    private long inflows;
    private long outflows;
  }
}
