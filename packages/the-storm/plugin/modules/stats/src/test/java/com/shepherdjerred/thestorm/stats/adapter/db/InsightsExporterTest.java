package com.shepherdjerred.thestorm.stats.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.InsightsWire;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

final class InsightsExporterTest {
  private static final String A = "11111111-1111-4111-8111-111111111111";
  private static final String B = "22222222-2222-4222-8222-222222222222";
  private static final String HIDDEN = "33333333-3333-4333-8333-333333333333";
  private static final String IGNORED = "44444444-4444-4444-8444-444444444444";
  private static final JsonMapper JSON = JsonMapper.builder().build();

  @Test
  void protectsAnUnacknowledgedSnapshotWhenTrimmingTheOutbox(@TempDir Path dir) {
    try (var db = StormDatabase.open(dir.resolve("outbox.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      db.migrate("shops", JooqStatsStore.class.getClassLoader());
      var exporter = new InsightsExporter(db, new InsightsExporter.Sources(false, false, true));
      var snapshot = UUID.randomUUID();
      var at = Instant.parse("2026-12-12T13:00:00Z");
      exporter.copyPage(snapshot, at, false, id -> false).join();
      var outbox = new StatsOutbox(db, 1);
      db.write(
              dsl -> {
                outbox.insert(
                    dsl, UUID.randomUUID(), at.toEpochMilli(), "{\"type\":\"connection_bounce\"}");
                outbox.trim(dsl);
                return true;
              })
          .join();
      assertThat(outbox.pending(10, true).join())
          .singleElement()
          .satisfies(event -> assertThat(event.eventId()).isEqualTo(snapshot));
    }
  }

  @Test
  void tradesSentBeforeStatsTookShopsAreSentAgainWithTheirShop(@TempDir Path dir) {
    try (var db = StormDatabase.open(dir.resolve("shops.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      db.migrate("shops", JooqStatsStore.class.getClassLoader());
      trade(db, "admin", 7L, null);
      trade(db, "catalog", null, "food");
      var exporter = new InsightsExporter(db, new InsightsExporter.Sources(false, false, true));

      var before = nextTrades(db, exporter);
      assertThat(before.valueStream().map(trade -> trade.required("tradeId").asLong()))
          .containsExactly(1L, 2L);
      assertThat(before.valueStream()).noneMatch(trade -> trade.has("shopId"));
      assertThat(nextTrades(db, exporter)).isEmpty();

      exporter.sendShopIds();
      var again = nextTrades(db, exporter);
      assertThat(again.valueStream().map(trade -> trade.required("tradeId").asLong()))
          .containsExactly(1L, 2L);
      assertThat(again.get(0).required("shopId").asLong()).isEqualTo(7L);
      assertThat(again.get(1).has("shopId")).isFalse();
      trade(db, "admin", 8L, null);
      assertThat(
              nextTrades(db, exporter)
                  .valueStream()
                  .map(trade -> trade.required("shopId").asLong()))
          .containsExactly(8L);
    }
  }

  private static JsonNode nextTrades(StormDatabase db, InsightsExporter exporter) {
    var id = UUID.randomUUID();
    exporter.copyPage(id, Instant.parse("2026-12-12T13:00:00Z"), false, player -> false).join();
    var store = new JooqStatsStore(db);
    var event = JSON.readTree(store.pendingEvents(1).join().getFirst().eventJson());
    store.acknowledgeEvents(List.of(id)).join();
    return event.required("trades");
  }

  private static void trade(
      StormDatabase db, String source, @Nullable Long shop, @Nullable String catalog) {
    db.write(dsl ->
            dsl.execute(
                """
                INSERT INTO shops_trade(source, shop_id, catalog_id, customer_id, customer_name,
                  direction, item_material, quantity, currency, price, at, owner_notified)
                VALUES (?, ?, ?, ?, 'PrivateName', 'buy', 'BREAD', 4, 'crystals', 50, 5000, 0)
                """,
                source,
                shop,
                catalog,
                A))
        .join();
  }

  @Test
  void exportsVisibleMutualPairsAndPaginatesCrystalTradesAfterAck(@TempDir Path dir) {
    try (var db = StormDatabase.open(dir.resolve("insights.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      db.migrate("shops", JooqStatsStore.class.getClassLoader());
      db.write(
              dsl -> {
                dsl.execute(
                    "CREATE TABLE friends_friendship(player_low TEXT, player_high TEXT, since BIGINT)");
                dsl.execute("CREATE TABLE chat_ignore(player TEXT, ignored TEXT)");
                for (var friend : List.of(B, HIDDEN, IGNORED)) {
                  dsl.execute("INSERT INTO friends_friendship VALUES (?, ?, 1000)", A, friend);
                }
                dsl.execute("INSERT INTO chat_ignore VALUES (?, ?)", IGNORED, A);
                dsl.execute(
                    """
                    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < ?)
                    INSERT INTO shops_trade(source, catalog_id, customer_id, customer_name, direction,
                      item_material, quantity, currency, price, at, owner_notified)
                      SELECT 'catalog', 'food', ?, 'PrivateName', 'buy', 'BREAD', 4,
                    CASE i WHEN 1 THEN 'frost_marks' ELSE 'crystals' END, 50, 5000, 0 FROM n
                    """,
                    InsightsWire.MAX_SHOP_TRADES + 2,
                    A);
                return true;
              })
          .join();
      var source = new InsightsExporter.Sources(true, true, true);
      var exporter = new InsightsExporter(db, source);
      var store = new JooqStatsStore(db);
      var firstId = UUID.randomUUID();
      var at = Instant.parse("2026-12-12T13:00:00Z");
      exporter.copyPage(firstId, at, true, UUID.fromString(HIDDEN)::equals).join();
      exporter.copyPage(UUID.randomUUID(), at, true, id -> false).join();
      var pending = store.pendingEvents(10).join();
      assertThat(pending).hasSize(1);
      var first = pending.getFirst().eventJson();
      assertThat(first).doesNotContain(HIDDEN, IGNORED, "PrivateName", "frost_marks");
      var event = JSON.readTree(first);
      assertThat(event.required("friendships").size()).isEqualTo(1);
      assertThat(event.required("friendships").get(0).required("playerHigh").asString())
          .isEqualTo(B);
      assertThat(event.required("trades").size()).isEqualTo(InsightsWire.MAX_SHOP_TRADES);
      assertThat(event.required("trades").get(0).required("tradeId").asLong()).isEqualTo(2L);
      assertThat(event.required("moreTrades").asBoolean()).isTrue();
      store.acknowledgeEvents(List.of(firstId)).join();
      exporter.copyPage(UUID.randomUUID(), at.plusSeconds(60), false, id -> false).join();
      var last = JSON.readTree(store.pendingEvents(1).join().getFirst().eventJson());
      assertThat(last.required("friendships").isNull()).isTrue();
      assertThat(last.required("trades").size()).isEqualTo(1);
      assertThat(last.required("moreTrades").asBoolean()).isFalse();
    }
  }
}
