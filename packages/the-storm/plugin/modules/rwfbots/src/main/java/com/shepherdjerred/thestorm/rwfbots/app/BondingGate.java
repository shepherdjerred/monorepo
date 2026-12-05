package com.shepherdjerred.thestorm.rwfbots.app;

import java.util.concurrent.CompletableFuture;

/**
 * The managed rollout gate for bot-player bonding. Evaluated off the main thread; adapters cache
 * the answer.
 */
public interface BondingGate extends AutoCloseable {

  /** Whether bot-player bonding is active right now. */
  CompletableFuture<Boolean> enabled();

  @Override
  void close();

  /** A gate that is always open, for tests or local servers without Flags. */
  static BondingGate open() {
    return new BondingGate() {
      @Override
      public CompletableFuture<Boolean> enabled() {
        return CompletableFuture.completedFuture(true);
      }

      @Override
      public void close() {}
    };
  }

  /** A gate that is always closed, when bonding is disabled. */
  static BondingGate closed() {
    return new BondingGate() {
      @Override
      public CompletableFuture<Boolean> enabled() {
        return CompletableFuture.completedFuture(false);
      }

      @Override
      public void close() {}
    };
  }
}
