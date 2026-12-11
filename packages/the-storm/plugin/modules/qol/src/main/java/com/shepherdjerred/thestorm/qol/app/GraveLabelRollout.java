package com.shepherdjerred.thestorm.qol.app;

import java.util.concurrent.CompletableFuture;

/** Whether graves show floating labels: a server-wide rollout, answered off the main thread. */
@FunctionalInterface
public interface GraveLabelRollout {

  CompletableFuture<Boolean> enabled();
}
