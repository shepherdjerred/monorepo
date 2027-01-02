package com.shepherdjerred.thestorm.creative.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import java.util.concurrent.CompletableFuture;

/** Dispatches visit storage completions and logs failures without blocking the main thread. */
record CreativeCallbacks(ModuleContext context) {
  void guarded(String what, Runnable work) {
    var _ =
        CompletableFuture.completedFuture(work)
            .thenAccept(Runnable::run)
            .whenComplete((ignored, failure) -> {
              if (failure != null)
                context.logger().error("Unexpected failure while {}", what, failure);
            });
  }

  <T> void listen(
      CompletableFuture<T> future,
      String what,
      java.util.function.Consumer<T> then,
      Runnable retry) {
    var _ =
        future.whenCompleteAsync(
            (value, failure) -> {
              if (failure != null || value == null) {
                if (failure != null) context.logger().error("Could not {}", what, failure);
                else context.logger().error("Could not {}", what);
                context.scheduler().runOnMainThreadLater(java.time.Duration.ofSeconds(2), retry);
                return;
              }
              guarded(what, () -> then.accept(value));
            },
            context.scheduler().mainThread());
  }
}
