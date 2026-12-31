package com.shepherdjerred.thestorm.towns.app;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** How many people visited each town in every finished Pacific week. Never says who. */
public interface TownVisitsRead {

  /**
   * One week, named by its Monday. {@code visitors} counts different people who aren't members, and
   * leaves out towns with fewer than {@link
   * com.shepherdjerred.thestorm.towns.domain.visit.TownVisit#MIN_VISITORS}.
   */
  record Week(LocalDate start, Map<UUID, Integer> visitors) {
    public Week {
      visitors = Map.copyOf(visitors);
    }
  }

  /** Every finished week since counting began at {@code since}, including ones with no towns. */
  record Visits(Instant since, List<Week> weeks) {
    public Visits {
      weeks = List.copyOf(weeks);
    }
  }

  CompletableFuture<Visits> finishedWeeks();
}
