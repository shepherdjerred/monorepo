package com.shepherdjerred.thestorm.quests.adapter.db;

import static com.shepherdjerred.thestorm.quests.adapter.db.generated.Tables.QUESTS_PLACED_BLOCK;
import static java.util.function.Function.identity;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.quests.app.PlacedBlockStore;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Block;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Change;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Entry;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Move;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Position;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.jooq.DSLContext;

/**
 * The database's FIFO writer restores the bounded projection. Events arriving before it is ready
 * queue behind the load. Once ready, the calling gameplay thread owns the projection and can
 * classify mining in event order. SQLite mutations always run on the writer and drain at close.
 */
public final class JooqPlacedBlocks implements PlacedBlockStore {

  private final StormDatabase database;
  private final ComponentLogger logger;
  private CompletableFuture<PlacedBlocks> ready;
  private final AtomicBoolean unavailable = new AtomicBoolean();

  public JooqPlacedBlocks(StormDatabase database, int capacity, long now, ComponentLogger logger) {
    this.database = database;
    this.logger = logger;
    this.ready = observeFailure(database.write(dsl -> restore(dsl, capacity, now)));
  }

  @Override
  public void place(List<Block> blocks, long expiresAt) {
    var _ = write(index -> index.place(blocks, expiresAt), identity());
  }

  @Override
  public CompletableFuture<Boolean> broken(Block block, long now) {
    return write(index -> index.breakBlock(block, now), PlacedBlocks.Break::change)
        .thenApply(PlacedBlocks.Break::mined);
  }

  @Override
  public void remove(List<Position> positions) {
    var _ = write(index -> index.remove(positions), identity());
  }

  @Override
  public void move(List<Move> moves, List<Position> destroyed, long now) {
    if (!moves.isEmpty() || !destroyed.isEmpty()) {
      var _ = write(index -> index.move(moves, destroyed, now), identity());
    }
  }

  @Override
  public void expire(long now) {
    var _ = write(index -> index.expire(now), identity());
  }

  private <T> CompletableFuture<T> write(
      Function<PlacedBlocks, T> changeIndex, Function<T, Change> changes) {
    if (unavailable.get()) {
      return CompletableFuture.failedFuture(
          new IllegalStateException("Quest placed-block tracking is unavailable"));
    }
    if (ready.state() == Future.State.SUCCESS) {
      var result = changeIndex.apply(ready.resultNow());
      var change = changes.apply(result);
      if (!change.removed().isEmpty() || !change.stored().isEmpty()) {
        var _ =
            observeFailure(
                database.write(dsl -> {
                  store(dsl, change);
                  return true;
                }));
      }
      return CompletableFuture.completedFuture(result);
    }

    // The preceding load or startup update was queued first, so resultNow never waits.
    var preceding = ready;
    var applied =
        observeFailure(
            database.write(dsl -> {
              var index = preceding.resultNow();
              var result = changeIndex.apply(index);
              store(dsl, changes.apply(result));
              return new Applied<>(index, result);
            }));
    ready = applied.thenApply(Applied::index);
    return applied.thenApply(Applied::result);
  }

  private record Applied<T>(PlacedBlocks index, T result) {}

  private <T> CompletableFuture<T> observeFailure(CompletableFuture<T> result) {
    return result.whenComplete((_, failure) -> {
      if (failure != null && unavailable.compareAndSet(false, true)) {
        // A failed commit can leave the projection ahead of SQLite. Stop classifying mining
        // until startup can reload a consistent projection.
        logger.error("Quest placed-block tracking failed; mining credit suspended", failure);
      }
    });
  }

  private static PlacedBlocks restore(DSLContext dsl, int capacity, long now) {
    dsl.deleteFrom(QUESTS_PLACED_BLOCK).where(QUESTS_PLACED_BLOCK.EXPIRES_AT.le(now)).execute();
    dsl.select(QUESTS_PLACED_BLOCK.SEQUENCE)
        .from(QUESTS_PLACED_BLOCK)
        .orderBy(QUESTS_PLACED_BLOCK.SEQUENCE.desc())
        .limit(1)
        .offset(capacity - 1)
        .fetchOptional(QUESTS_PLACED_BLOCK.SEQUENCE)
        .ifPresent(oldest ->
            dsl.deleteFrom(QUESTS_PLACED_BLOCK)
                .where(QUESTS_PLACED_BLOCK.SEQUENCE.lt(oldest))
                .execute());
    var entries =
        dsl.selectFrom(QUESTS_PLACED_BLOCK)
            .orderBy(QUESTS_PLACED_BLOCK.SEQUENCE)
            .fetch(row ->
                new Entry(
                    new Block(
                        new Position(row.getWorld(), row.getX(), row.getY(), row.getZ()),
                        row.getMaterial()),
                    row.getExpiresAt()));
    return new PlacedBlocks(capacity, entries);
  }

  private static void store(DSLContext dsl, Change change) {
    for (var position : change.removed()) {
      dsl.deleteFrom(QUESTS_PLACED_BLOCK)
          .where(QUESTS_PLACED_BLOCK.WORLD.eq(position.world()))
          .and(QUESTS_PLACED_BLOCK.X.eq(position.x()))
          .and(QUESTS_PLACED_BLOCK.Y.eq(position.y()))
          .and(QUESTS_PLACED_BLOCK.Z.eq(position.z()))
          .execute();
    }
    for (var entry : change.stored()) {
      var position = entry.block().position();
      dsl.insertInto(QUESTS_PLACED_BLOCK)
          .set(QUESTS_PLACED_BLOCK.WORLD, position.world())
          .set(QUESTS_PLACED_BLOCK.X, position.x())
          .set(QUESTS_PLACED_BLOCK.Y, position.y())
          .set(QUESTS_PLACED_BLOCK.Z, position.z())
          .set(QUESTS_PLACED_BLOCK.MATERIAL, entry.block().material())
          .set(QUESTS_PLACED_BLOCK.EXPIRES_AT, entry.expiresAt())
          .execute();
    }
  }
}
