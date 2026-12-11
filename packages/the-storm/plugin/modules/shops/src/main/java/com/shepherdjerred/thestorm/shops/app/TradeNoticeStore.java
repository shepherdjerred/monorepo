package com.shepherdjerred.thestorm.shops.app;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Which chest shop owners turned trade messages off. */
public interface TradeNoticeStore {

  /** Every owner with trade messages off. */
  CompletableFuture<Set<UUID>> quiet();

  /** Records whether {@code owner} gets trade messages. */
  CompletableFuture<Void> save(UUID owner, boolean notices);
}
