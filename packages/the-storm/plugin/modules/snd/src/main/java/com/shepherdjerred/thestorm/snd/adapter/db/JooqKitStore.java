package com.shepherdjerred.thestorm.snd.adapter.db;

import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_KIT_OWNED;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_KIT_PURCHASE;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_PLAYER_PREFS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.snd.adapter.db.generated.tables.records.SndKitPurchaseRecord;
import com.shepherdjerred.thestorm.snd.app.shop.KitPrefs;
import com.shepherdjerred.thestorm.snd.app.shop.KitShop;
import com.shepherdjerred.thestorm.snd.app.shop.KitStore;
import com.shepherdjerred.thestorm.snd.app.shop.Purchase;
import com.shepherdjerred.thestorm.snd.domain.kit.KitLayout;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** {@link KitStore} over {@code snd_kit_owned} and the {@code snd_kit_purchase} outbox. */
public final class JooqKitStore implements KitStore {

  static final String PENDING = "PENDING";
  static final String GRANTED = "GRANTED";
  static final String CANCELLED = "CANCELLED";
  static final String PURCHASE = "PURCHASE";

  private final StormDatabase database;

  public JooqKitStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Set<String>> owned(UUID player) {
    return database.read(dsl ->
        Set.copyOf(
            dsl.select(SND_KIT_OWNED.KIT)
                .from(SND_KIT_OWNED)
                .where(SND_KIT_OWNED.PLAYER.eq(player.toString()))
                .fetch(SND_KIT_OWNED.KIT)));
  }

  @Override
  public CompletableFuture<Boolean> begin(Purchase purchase) {
    return database.write(dsl -> {
      var player = purchase.player().toString();
      var owned =
          dsl.fetchExists(
              dsl.selectFrom(SND_KIT_OWNED)
                  .where(SND_KIT_OWNED.PLAYER.eq(player))
                  .and(SND_KIT_OWNED.KIT.eq(purchase.kit())));
      var pending =
          dsl.fetchExists(
              dsl.selectFrom(SND_KIT_PURCHASE)
                  .where(SND_KIT_PURCHASE.PLAYER.eq(player))
                  .and(SND_KIT_PURCHASE.KIT.eq(purchase.kit()))
                  .and(SND_KIT_PURCHASE.STATUS.eq(PENDING)));
      if (owned || pending) {
        return false;
      }
      dsl.insertInto(SND_KIT_PURCHASE)
          .set(SND_KIT_PURCHASE.ID, purchase.id().toString())
          .set(SND_KIT_PURCHASE.PLAYER, player)
          .set(SND_KIT_PURCHASE.KIT, purchase.kit())
          .set(SND_KIT_PURCHASE.CURRENCY, KitShop.CURRENCY.key())
          .set(SND_KIT_PURCHASE.PRICE, purchase.price())
          .set(SND_KIT_PURCHASE.STATUS, PENDING)
          .set(SND_KIT_PURCHASE.CREATED_AT, purchase.at().toEpochMilli())
          .execute();
      return true;
    });
  }

  @Override
  public CompletableFuture<Void> grant(UUID purchase, Instant at) {
    return Writes.done(
        database.write(dsl -> {
          var row = fetch(dsl, purchase);
          switch (row.getStatus()) {
            case GRANTED -> {
              return false;
            }
            case CANCELLED ->
                throw new IllegalStateException(
                    "purchase " + purchase + " was cancelled; it cannot be granted");
            default -> {}
          }
          dsl.insertInto(SND_KIT_OWNED)
              .set(SND_KIT_OWNED.PLAYER, row.getPlayer())
              .set(SND_KIT_OWNED.KIT, row.getKit())
              .set(SND_KIT_OWNED.ACQUIRED_AT, at.toEpochMilli())
              .set(SND_KIT_OWNED.SOURCE, PURCHASE)
              .onConflictDoNothing()
              .execute();
          settle(dsl, purchase, GRANTED, at);
          return true;
        }));
  }

  @Override
  public CompletableFuture<Void> cancel(UUID purchase, Instant at) {
    return Writes.done(
        database.write(dsl -> {
          var row = fetch(dsl, purchase);
          if (GRANTED.equals(row.getStatus())) {
            throw new IllegalStateException(
                "purchase " + purchase + " was granted; it cannot be cancelled");
          }
          settle(dsl, purchase, CANCELLED, at);
          return true;
        }));
  }

  @Override
  public CompletableFuture<List<Purchase>> pending() {
    return database.read(dsl ->
        dsl
            .selectFrom(SND_KIT_PURCHASE)
            .where(SND_KIT_PURCHASE.STATUS.eq(PENDING))
            .orderBy(SND_KIT_PURCHASE.CREATED_AT, SND_KIT_PURCHASE.ID)
            .fetch()
            .stream()
            .map(JooqKitStore::toPurchase)
            .toList());
  }

  @Override
  public CompletableFuture<KitPrefs> prefs(UUID player) {
    return database.read(dsl ->
        dsl.selectFrom(SND_PLAYER_PREFS)
            .where(SND_PLAYER_PREFS.PLAYER.eq(player.toString()))
            .fetchOptional()
            .map(row ->
                new KitPrefs(
                    Optional.ofNullable(row.getLastKit()),
                    KitLayoutsJson.read(row.getKitLayouts())))
            .orElse(KitPrefs.NONE));
  }

  @Override
  public CompletableFuture<Void> saveLayout(UUID player, String kit, KitLayout layout) {
    return Writes.done(
        database.write(dsl -> {
          var id = player.toString();
          var row =
              dsl.selectFrom(SND_PLAYER_PREFS)
                  .where(SND_PLAYER_PREFS.PLAYER.eq(id))
                  .fetchOptional();
          var layouts =
              new HashMap<>(
                  row.map(r -> KitLayoutsJson.read(r.getKitLayouts())).orElseGet(Map::of));
          layouts.put(kit, layout);
          var json = KitLayoutsJson.write(layouts);
          if (row.isPresent()) {
            dsl.update(SND_PLAYER_PREFS)
                .set(SND_PLAYER_PREFS.KIT_LAYOUTS, json)
                .where(SND_PLAYER_PREFS.PLAYER.eq(id))
                .execute();
          } else {
            // A new row keeps Red Warfare's default of auto team chat on.
            dsl.insertInto(SND_PLAYER_PREFS)
                .set(SND_PLAYER_PREFS.PLAYER, id)
                .set(SND_PLAYER_PREFS.TEAM_CHAT, true)
                .set(SND_PLAYER_PREFS.KIT_LAYOUTS, json)
                .execute();
          }
          return true;
        }));
  }

  private static void settle(DSLContext dsl, UUID purchase, String status, Instant at) {
    dsl.update(SND_KIT_PURCHASE)
        .set(SND_KIT_PURCHASE.STATUS, status)
        .set(SND_KIT_PURCHASE.SETTLED_AT, at.toEpochMilli())
        .where(SND_KIT_PURCHASE.ID.eq(purchase.toString()))
        .execute();
  }

  private static SndKitPurchaseRecord fetch(DSLContext dsl, UUID purchase) {
    var row =
        dsl.selectFrom(SND_KIT_PURCHASE)
            .where(SND_KIT_PURCHASE.ID.eq(purchase.toString()))
            .fetchOne();
    if (row == null) {
      throw new IllegalStateException("no kit purchase " + purchase);
    }
    return row;
  }

  private static Purchase toPurchase(SndKitPurchaseRecord row) {
    return new Purchase(
        UUID.fromString(row.getId()),
        UUID.fromString(row.getPlayer()),
        row.getKit(),
        row.getPrice(),
        Instant.ofEpochMilli(row.getCreatedAt()));
  }
}
