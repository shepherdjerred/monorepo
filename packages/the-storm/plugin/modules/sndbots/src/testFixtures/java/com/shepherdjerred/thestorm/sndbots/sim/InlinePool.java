package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import java.util.concurrent.Executor;

/** Runs each task as soon as it is given one, on the thread that gives it. */
final class InlinePool implements ComputePool {

  @Override
  public Executor executor() {
    return Runnable::run;
  }

  @Override
  public void close() {}
}
