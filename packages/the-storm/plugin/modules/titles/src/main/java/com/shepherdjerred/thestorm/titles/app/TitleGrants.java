package com.shepherdjerred.thestorm.titles.app;

import java.time.Instant;
import java.util.UUID;
import java.util.Set;
import java.util.concurrent.CompletableFuture;

/** Idempotent durable title grants from other gameplay modules. */
public interface TitleGrants {
  CompletableFuture<Void> grant(UUID player, String titleId, Instant earnedAt);

  CompletableFuture<Void> grantSeasonal(
      UUID player, String titleId, String displayName, Instant earnedAt);

  /** Grants a configured permanent title and reports whether it was newly recorded. */
  CompletableFuture<Boolean> grant(UUID player, String titleId, String note);

  boolean grantable(String titleId);

  CompletableFuture<Set<String>> granted(UUID player);
}
