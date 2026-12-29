package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.Instant;
import java.util.concurrent.CompletableFuture;

/** Claims, permanent world slot and treasury payment are one database transaction. */
@FunctionalInterface
public interface OutpostStore {
  CompletableFuture<Boolean> purchase(ClaimPlan plan, Town town, Instant at);
}
