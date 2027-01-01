package com.shepherdjerred.thestorm.core.item;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Deliver serialized items to a durable mailbox. Reuse the operation ID on retry. */
@FunctionalInterface
public interface ItemReturns {
  CompletableFuture<Void> send(UUID operation, UUID player, String title, List<byte[]> items);
}
