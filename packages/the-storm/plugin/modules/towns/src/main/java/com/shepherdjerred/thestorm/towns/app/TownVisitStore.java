package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.visit.TownVisit;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Set;
import java.util.concurrent.CompletableFuture;

/** Keeps this week's visitors, and only their number once the week is over. */
public interface TownVisitStore {

  /** Adds visitors to {@code week}. One already in it changes nothing. */
  CompletableFuture<Void> record(LocalDate week, Set<TownVisit> visits);

  /** Counts up every week before {@code week} and forgets who visited in them. */
  CompletableFuture<Void> finishBefore(LocalDate week, Instant now);
}
