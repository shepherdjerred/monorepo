package com.shepherdjerred.thestorm.arena.app.store;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Durable crystal payouts, keyed for replay through the economy ledger. */
public interface CrystalRewardStore {
  record Payment(UUID id, UUID player, long crystals, String reason) {}

  record Milestone(int wave, LocalDate day, Instant at) {}

  /**
   * Stores the first payment for a key and returns it while unpaid. A milestone's daily claim and
   * payout commit together. A legacy item-vault claim on that day counts as a claim.
   */
  CompletableFuture<Optional<Payment>> enqueue(Payment payment, Optional<Milestone> milestone);

  CompletableFuture<List<Payment>> pending();

  /** Returns true only for the caller that first marks the payment settled. */
  CompletableFuture<Boolean> markPaid(UUID payment);
}
