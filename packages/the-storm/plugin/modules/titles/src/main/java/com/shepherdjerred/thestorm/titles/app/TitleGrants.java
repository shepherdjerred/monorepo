package com.shepherdjerred.thestorm.titles.app;

import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Idempotent durable title grants from other gameplay modules. */
public interface TitleGrants {
  CompletableFuture<Void> grant(UUID player, String titleId, Instant earnedAt);

  CompletableFuture<Void> grantSeasonal(
      UUID player, String titleId, String displayName, Instant earnedAt);
}
