package com.shepherdjerred.thestorm.arena.adapter.db;

import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_CRYSTAL_REWARDS;
import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_VAULT_CLAIMS;

import com.shepherdjerred.thestorm.arena.adapter.db.generated.tables.records.ArenaCrystalRewardsRecord;
import com.shepherdjerred.thestorm.arena.app.store.CrystalRewardStore;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** The arena's persistent handoff to the economy ledger. */
public final class JooqCrystalRewardStore implements CrystalRewardStore {
  private final StormDatabase database;

  public JooqCrystalRewardStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Optional<Payment>> enqueue(
      Payment payment, Optional<Milestone> milestone) {
    return database.write(dsl -> {
      var existing =
          dsl.selectFrom(ARENA_CRYSTAL_REWARDS)
              .where(ARENA_CRYSTAL_REWARDS.ID.eq(payment.id().toString()))
              .fetchOne();
      if (existing != null) {
        return existing.getPaid() == 0 ? Optional.of(fromRow(existing)) : Optional.empty();
      }
      if (milestone.isPresent() && !claim(dsl, payment, milestone.orElseThrow())) {
        return Optional.empty();
      }
      dsl.insertInto(ARENA_CRYSTAL_REWARDS)
          .set(ARENA_CRYSTAL_REWARDS.ID, payment.id().toString())
          .set(ARENA_CRYSTAL_REWARDS.PLAYER, payment.player().toString())
          .set(ARENA_CRYSTAL_REWARDS.AMOUNT, payment.crystals())
          .set(ARENA_CRYSTAL_REWARDS.REASON, payment.reason())
          .execute();
      return Optional.of(payment);
    });
  }

  private static boolean claim(DSLContext dsl, Payment payment, Milestone milestone) {
    return dsl.insertInto(ARENA_VAULT_CLAIMS)
            .set(ARENA_VAULT_CLAIMS.PLAYER, payment.player().toString())
            .set(ARENA_VAULT_CLAIMS.WAVE, milestone.wave())
            .set(ARENA_VAULT_CLAIMS.DAY, milestone.day().toString())
            .set(ARENA_VAULT_CLAIMS.CLAIMED_AT, milestone.at().toEpochMilli())
            .onConflictDoNothing()
            .execute()
        == 1;
  }

  @Override
  public CompletableFuture<List<Payment>> pending() {
    return database.read(dsl ->
        dsl.selectFrom(ARENA_CRYSTAL_REWARDS)
            .where(ARENA_CRYSTAL_REWARDS.PAID.eq(0))
            .orderBy(ARENA_CRYSTAL_REWARDS.ID)
            .fetch(JooqCrystalRewardStore::fromRow));
  }

  @Override
  public CompletableFuture<Boolean> markPaid(UUID payment) {
    return database.write(dsl ->
        dsl.update(ARENA_CRYSTAL_REWARDS)
                .set(ARENA_CRYSTAL_REWARDS.PAID, 1)
                .where(ARENA_CRYSTAL_REWARDS.ID.eq(payment.toString()))
                .and(ARENA_CRYSTAL_REWARDS.PAID.eq(0))
                .execute()
            == 1);
  }

  private static Payment fromRow(ArenaCrystalRewardsRecord row) {
    return new Payment(
        UUID.fromString(row.getId()),
        UUID.fromString(row.getPlayer()),
        row.getAmount(),
        row.getReason());
  }
}
