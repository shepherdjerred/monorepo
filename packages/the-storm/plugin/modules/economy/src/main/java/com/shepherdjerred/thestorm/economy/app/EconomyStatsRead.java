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

  /** One crystal payment from a player to the server. */
  record ServerPayment(long ledgerId, UUID player, String reason, Paid paid) {}

  /** What a payment moved, and when. */
  record Paid(long amount, Instant at) {}

  /**
   * Up to {@code limit} crystal payments from players to the server made at or after {@code since},
   * whose reason starts with {@code reasonPrefix}, in ledger id order after {@code afterId}.
   */
  CompletableFuture<List<ServerPayment>> serverPayments(
      String reasonPrefix, Instant since, long afterId, int limit);

  /** Sums all stored account balances by account kind and currency. */
  CompletableFuture<SupplySummary> supplySummary();

  /**
   * Aggregates server crystal flows over UTC calendar days through the current capture, by what
   * they were for: a label of {@link com.shepherdjerred.thestorm.economy.domain.FlowReason}, not
   * the ledger's own reason.
   */
  CompletableFuture<List<DailyLedgerFlow>> dailyLedgerFlows(Instant capturedAt, int days);

  /** Crystal balances of every town account. */
  CompletableFuture<Map<UUID, Long>> allTownTreasuries();

  /** Distinct player UUIDs that hold an account in any currency. */
  CompletableFuture<Set<UUID>> knownPlayers();
}
