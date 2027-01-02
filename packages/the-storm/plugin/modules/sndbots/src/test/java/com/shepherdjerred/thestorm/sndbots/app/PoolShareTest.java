package com.shepherdjerred.thestorm.sndbots.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicIntegerArray;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class PoolShareTest {

  /** A pool of {@code parallelism} workers whose tasks go to {@code executor}. */
  private record Pool(Executor executor, int parallelism) implements ComputePool {
    @Override
    public void close() {}
  }

  @Test
  void everyPieceIsDoneOnce() {
    var done = new AtomicIntegerArray(500);
    new PoolShare(new Pool(task -> Thread.ofVirtual().start(task), 8))
        .each(done.length(), done::incrementAndGet);
    for (var piece = 0; piece < done.length(); piece++) assertThat(done.get(piece)).isOne();
  }

  @Test
  void aBusyPoolLeavesTheWorkToTheCallerAndKeepsHalfFree() {
    var waiting = new ArrayList<Runnable>();
    var done = new ArrayList<Integer>();
    new PoolShare(new Pool(waiting::add, 8)).each(5, done::add);
    assertThat(done).isEqualTo(List.of(0, 1, 2, 3, 4));
    assertThat(waiting).hasSize(3);
    waiting.forEach(Runnable::run);
    assertThat(done).hasSize(5);
  }

  /**
   * As a battlefield is baked: on a worker of the same pool, with every other worker baking too.
   */
  @ParameterizedTest
  @ValueSource(ints = {1, 2, 4})
  void aPoolFullOfBakesFinishesThemAll(int workers) throws Exception {
    try (var threads = Executors.newFixedThreadPool(workers)) {
      var share = new PoolShare(new Pool(threads, workers));
      var allBaking = new CyclicBarrier(workers);
      var bakes = new ArrayList<Future<Integer>>();
      for (var bake = 0; bake < workers; bake++) {
        bakes.add(
            threads.submit(() -> {
              allBaking.await();
              var done = new AtomicInteger();
              share.each(200, piece -> done.incrementAndGet());
              return done.get();
            }));
      }
      for (var bake : bakes) assertThat(bake.get(30, TimeUnit.SECONDS)).isEqualTo(200);
    }
  }

  @Test
  void aFailedPieceFailsTheWhole() {
    var share = new PoolShare(new Pool(task -> Thread.ofVirtual().start(task), 8));
    assertThatThrownBy(() -> share.each(50, PoolShareTest::refuseSeven))
        .isInstanceOf(IllegalStateException.class)
        .hasRootCauseMessage("seven");
  }

  private static void refuseSeven(int piece) {
    if (piece == 7) throw new IllegalArgumentException("seven");
  }
}
