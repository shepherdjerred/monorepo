package com.shepherdjerred.thestorm.economy.app;

import com.shepherdjerred.thestorm.core.players.RecordedNames;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Read-only analytics over economy balances and ledger flows for other modules. */
public interface EconomyStatsRead extends RecordedNames {

  /** Total currency held across player and town accounts. */
  record SupplySummary(long totalPlayerCrystals, long totalTownCrystals, long totalRwfCredits) {}

  /** Server-side inflows and outflows for one UTC day and transfer reason. */
  record DailyLedgerFlow(String day, String reason, long inflows, long outflows, long net) {}

  /** Sums all stored account balances by account kind and currency. */
  CompletableFuture<SupplySummary> supplySummary();

  /** Aggregates server crystal flows over UTC calendar days through the current capture. */
  CompletableFuture<List<DailyLedgerFlow>> dailyLedgerFlows(Instant capturedAt, int days);

  /** Crystal balances of every town account. */
  CompletableFuture<Map<UUID, Long>> allTownTreasuries();

  /** Distinct player UUIDs that hold an account in any currency. */
  CompletableFuture<Set<UUID>> knownPlayers();
}
