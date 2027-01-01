package com.shepherdjerred.thestorm.stats.adapter.db;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.InsightsWire;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Predicate;
import org.jooq.DSLContext;

/**
 * Copy a bounded page of settled crystal trades and the current mutual friend list. All reads,
 * serialization, checkpointing and outbox writes run on the database writer. No invitation, name,
 * shop location or arbitrary item metadata crosses the boundary.
 */
public final class InsightsExporter {
  private static final TradeStream WITHOUT_SHOPS = new TradeStream("shop-trades", false);

  /** Its cursor starts at the first trade, so trades sent without their shop are sent again. */
  private static final TradeStream WITH_SHOPS = new TradeStream("shop-trades-with-shop", true);

  private final StormDatabase database;
  private final Sources sources;
  private volatile TradeStream tradeStream = WITHOUT_SHOPS;

  private record TradeStream(String cursor, boolean shopIds) {}

  public record Sources(boolean friends, boolean chat, boolean shops) {}

  public InsightsExporter(StormDatabase database, Sources sources) {
    this.database = database;
    this.sources = sources;
  }

  /** From now on trades name their shop. Called once storm-stats says it takes that. */
  public void sendShopIds() {
    tradeStream = WITH_SHOPS;
  }

  public boolean sendsShopIds() {
    return tradeStream.shopIds();
  }

  public CompletableFuture<Void> copyPage(
      UUID id, Instant now, boolean visibilityReady, Predicate<UUID> hidden) {
    var stream = tradeStream;
    return database
        .write(dsl -> {
          // A queued snapshot already owns the cursor. Do not accumulate historical
          // copies of the friend graph during an outage.
          if (dsl.fetchOne(
                  "SELECT 1 FROM stats_outbox WHERE json_extract(event_json, '$.type') = 'insights_snapshot' LIMIT 1")
              != null) return false;
          var pairs = sources.friends() && visibilityReady ? friendships(dsl, hidden) : null;
          var trades = sources.shops() ? trades(dsl, stream) : null;
          boolean more = trades != null && trades.size() > InsightsWire.MAX_SHOP_TRADES;
          var page =
              more && trades != null ? trades.subList(0, InsightsWire.MAX_SHOP_TRADES) : trades;
          var snapshot =
              new InsightsWire.InsightsSnapshotEvent(
                  "insights_snapshot",
                  id.toString(),
                  now.toString(),
                  new InsightsWire.Snapshot(pairs, page, more));
          StaffEvidenceExporter.enqueue(dsl, id.toString(), now, snapshot);
          if (page != null && !page.isEmpty()) {
            StaffEvidenceExporter.checkpoint(dsl, stream.cursor(), page.getLast().tradeId());
          }
          return true;
        })
        .thenAccept(ignored -> {});
  }

  private List<InsightsWire.FriendPair> friendships(DSLContext dsl, Predicate<UUID> hidden) {
    String ignores =
        sources.chat()
            ? """
            WHERE NOT EXISTS (
              SELECT 1 FROM chat_ignore
              WHERE (player = f.player_low AND ignored = f.player_high)
                 OR (player = f.player_high AND ignored = f.player_low)
            )
            """
            : "";
    var rows =
        dsl.fetch(
            "SELECT player_low, player_high, since FROM friends_friendship f "
                + ignores
                + " ORDER BY player_low, player_high LIMIT ?",
            InsightsWire.MAX_FRIEND_PAIRS + 1);
    if (rows.size() > InsightsWire.MAX_FRIEND_PAIRS) {
      throw new IllegalStateException("Friend list exceeds the atomic Stats snapshot limit");
    }
    return rows.stream()
        .filter(row -> !hidden.test(UUID.fromString(row.get("player_low", String.class))))
        .filter(row -> !hidden.test(UUID.fromString(row.get("player_high", String.class))))
        .map(row ->
            new InsightsWire.FriendPair(
                row.get("player_low", String.class),
                row.get("player_high", String.class),
                Instant.ofEpochMilli(row.get("since", Long.class)).toString()))
        .toList();
  }

  private static List<InsightsWire.ShopTrade> trades(DSLContext dsl, TradeStream stream) {
    return dsl.fetch(
            """
            SELECT id, shop_id, at, customer_id, owner_id, source, direction, item_material, quantity, price
            FROM shops_trade WHERE id > ? AND currency = 'crystals' ORDER BY id LIMIT ?
            """,
            StaffEvidenceExporter.cursor(dsl, stream.cursor()),
            InsightsWire.MAX_SHOP_TRADES + 1)
        .map(row ->
            new InsightsWire.ShopTrade(
                row.get("id", Long.class),
                Instant.ofEpochMilli(row.get("at", Long.class)).toString(),
                new InsightsWire.TradeContext(
                    row.get("customer_id", String.class),
                    row.get("owner_id", String.class),
                    row.get("source", String.class),
                    row.get("direction", String.class)),
                new InsightsWire.TradeLine(
                    row.get("item_material", String.class),
                    row.get("quantity", Integer.class),
                    row.get("price", Long.class),
                    stream.shopIds() ? row.get("shop_id", Long.class) : null)));
  }
}
