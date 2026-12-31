package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Pages;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import com.shepherdjerred.thestorm.stats.domain.SessionLedger;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

/** Who beat whom in Search and Destroy matches, from the log each finished match leaves. */
public final class RwfKillDetails {
  private static final Duration PERIOD = Duration.ofMinutes(10);

  /** Stats covers 2026 onwards, by the Pacific days it counts in. */
  private static final Instant HISTORY_START =
      LocalDate.of(2026, 1, 1).atStartOfDay(SessionLedger.PACIFIC_ZONE).toInstant();

  static final int LOG_PAGE = 500;

  private final SndAnalyticsRead matches;
  private final Supplier<CompletableFuture<Boolean>> supported;

  /** {@code supported} says whether storm-stats takes kills. One without them refuses the event. */
  public RwfKillDetails(SndAnalyticsRead matches, Supplier<CompletableFuture<Boolean>> supported) {
    this.matches = matches;
    this.supported = supported;
  }

  public List<DetailStream<?>> streams() {
    return List.of(
        new DetailStream<>(
            DetailsWire.RWF_KILLS,
            PERIOD,
            this::read,
            new Pages<>(DetailsWire.MAX_RWF_KILLS, DetailsWire.RwfKills::new)));
  }

  private CompletableFuture<List<Row<DetailsWire.RwfKill>>> read() {
    return supported
        .get()
        .thenCompose(
            yes -> yes ? after(Optional.empty(), new ArrayList<>()) : DetailStream.notCollected());
  }

  private CompletableFuture<List<Row<DetailsWire.RwfKill>>> after(
      Optional<SndAnalyticsRead.LogEntry> last, List<Row<DetailsWire.RwfKill>> rows) {
    return matches
        .kills(HISTORY_START, last, LOG_PAGE)
        .thenCompose(page -> {
          page.forEach(kill -> rows.add(row(kill)));
          return page.size() < LOG_PAGE
              ? CompletableFuture.completedFuture(rows)
              : after(Optional.of(page.getLast().entry()), rows);
        });
  }

  private static Row<DetailsWire.RwfKill> row(SndAnalyticsRead.Kill kill) {
    var entry = kill.entry();
    var killer = kill.fighters().killer();
    return new Row<>(
        entry.matchId() + ":" + entry.sequence(),
        new DetailsWire.RwfKill(
            new DetailsWire.RwfKillEntry(
                entry.matchId().toString(), entry.sequence(), kill.at().toString()),
            new DetailsWire.RwfDeath(
                killer == null ? null : fighter(killer),
                fighter(kill.fighters().victim()),
                kill.method().killerKit(),
                kill.method().cause())));
  }

  /** A bot's UUID belongs to its body in that match, so it says nothing about which bot it was. */
  private static DetailsWire.RwfFighter fighter(UUID id) {
    return new DetailsWire.RwfFighter(id.version() == 2 ? null : id.toString());
  }
}
