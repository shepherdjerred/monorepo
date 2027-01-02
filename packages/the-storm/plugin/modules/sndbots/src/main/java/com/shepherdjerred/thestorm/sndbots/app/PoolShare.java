package com.shepherdjerred.thestorm.sndbots.app;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.sndbots.domain.map.Workshare;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.function.IntConsumer;
import java.util.stream.IntStream;

/**
 * Shares a bake between the pool thread it runs on and idle pool threads, using at most half the
 * pool so that bots already fighting keep thinking. The calling thread takes pieces too and waits
 * only for pieces another thread has started, so a busy pool slows the bake and never stalls it. It
 * does wait, so it must be used from a pool thread and never from the server's.
 */
public final class PoolShare implements Workshare {

  private final ComputePool pool;

  public PoolShare(ComputePool pool) {
    this.pool = pool;
  }

  @Override
  public void each(int count, IntConsumer piece) {
    // Running a task another thread has taken does nothing, so everyone goes through the lot.
    var tasks =
        IntStream.range(0, count)
            .mapToObj(index -> new FutureTask<>(() -> piece.accept(index), index))
            .toList();
    var helpers = Math.min(pool.parallelism() / 2, count) - 1;
    for (var helper = 0; helper < helpers; helper++)
      pool.executor().execute(() -> tasks.forEach(FutureTask::run));
    tasks.forEach(FutureTask::run);
    tasks.forEach(PoolShare::finish);
  }

  private static void finish(Future<?> task) {
    try {
      task.get();
    } catch (ExecutionException failed) {
      throw new IllegalStateException("a piece of the bake failed", failed);
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("the bake was interrupted", interrupted);
    }
  }
}
