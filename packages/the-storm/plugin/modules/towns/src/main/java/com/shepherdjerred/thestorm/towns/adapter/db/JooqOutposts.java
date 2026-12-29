package com.shepherdjerred.thestorm.towns.adapter.db;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.TransactionalPayments;
import com.shepherdjerred.thestorm.towns.app.OutpostStore;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan;
import com.shepherdjerred.thestorm.towns.domain.claiming.ExpansionPolicy;
import com.shepherdjerred.thestorm.towns.domain.claiming.OutpostSlots;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** Verifies the local slot counter against committed land before debiting the town account. */
public final class JooqOutposts implements OutpostStore {
  private final StormDatabase database;
  private final TransactionalPayments payments;
  private final ExpansionPolicy policy;

  public JooqOutposts(
      StormDatabase database, TransactionalPayments payments, ExpansionPolicy policy) {
    this.database = database;
    this.payments = payments;
    this.policy = policy;
  }

  @Override
  public CompletableFuture<Boolean> purchase(ClaimPlan plan, Town town, Instant at) {
    return database.write(dsl -> {
      var slot = plan.outpost().orElseThrow();
      if (!town.id().equals(plan.town()) || !currentSlot(dsl, plan).equals(slot)) {
        throw new IllegalStateException("outpost quote changed");
      }
      if (slot.price() > 0 && !pay(dsl, plan, slot, at)) return false;
      JooqLand.add(dsl, plan, at);
      JooqTownsStore.saveTown(dsl, town);
      return true;
    });
  }

  private ClaimPlan.Slot currentSlot(DSLContext dsl, ClaimPlan plan) {
    var id = plan.town().toString();
    var world = plan.center().world();
    var core =
        dsl.fetchSingle("select world, chunk_x, chunk_z from towns_center where town_id = ?", id);
    var center =
        new ChunkPos(
            core.get(0, String.class), core.get(1, Integer.class), core.get(2, Integer.class));
    var held = new ArrayList<ChunkPos>();
    for (var row :
        dsl.fetch("select world, chunk_x, chunk_z from towns_claim where town_id = ?", id)) {
      held.add(
          new ChunkPos(
              row.get(0, String.class), row.get(1, Integer.class), row.get(2, Integer.class)));
    }
    if (held.size() != plan.owned()) throw new IllegalStateException("town's claims changed");
    int paid =
        dsl.fetchSingle(
                "select count(*) from towns_outpost_slot where town_id = ? and world = ?",
                id,
                world)
            .get(0, Integer.class);
    return OutpostSlots.next(
            held, center, world, new OutpostSlots.Prices(paid, policy.outpostPrices()))
        .orElseThrow();
  }

  private boolean pay(DSLContext dsl, ClaimPlan plan, ClaimPlan.Slot slot, Instant at) {
    String world = plan.center().world();
    String reason = "town:outpost:" + plan.town() + ":" + world + ":" + slot.number();
    UUID key = UUID.nameUUIDFromBytes(reason.getBytes(StandardCharsets.UTF_8));
    var transfer =
        new KeyedTransfer(
            key,
            new AccountId.Town(plan.town()),
            new AccountId.Server(),
            Money.crystals(slot.price()),
            reason);
    if (!payments.transferOnce(dsl, transfer).isOk()) return false;
    dsl.execute(
        """
        insert into towns_outpost_slot
            (town_id, world, slot, price, purchase_key, bought_by, bought_at)
        values (?, ?, ?, ?, ?, ?, ?)
        """,
        plan.town().toString(),
        world,
        slot.number(),
        slot.price(),
        key.toString(),
        plan.player().toString(),
        at.toEpochMilli());
    return true;
  }
}
