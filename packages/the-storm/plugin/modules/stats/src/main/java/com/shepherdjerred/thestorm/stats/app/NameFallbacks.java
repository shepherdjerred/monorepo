package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.core.players.RecordedNames;
import com.shepherdjerred.thestorm.core.players.RecordedNames.RecordedName;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.slf4j.Logger;

/**
 * Names for players the stats module has never seen join, from what other modules stored. A stats
 * name always wins. Among the others the most recently written wins; stores that keep no time rank
 * after those that do, in the order given.
 */
public final class NameFallbacks {

  private final List<RecordedNames> sources;
  private final Logger logger;

  public NameFallbacks(List<RecordedNames> sources, Logger logger) {
    this.sources = List.copyOf(sources);
    this.logger = logger;
  }

  /** {@code everySourceRead} is false when some store failed, so names it holds may be missing. */
  public record Names(Map<UUID, String> byPlayer, boolean everySourceRead) {
    public Names {
      byPlayer = Map.copyOf(byPlayer);
    }
  }

  /** What one store returned, or an empty value when it failed. */
  private record Attempt<T>(T value, boolean worked) {}

  /** The stats module's own names, filled from {@code sources}. A store that fails is skipped. */
  public static CompletableFuture<Map<UUID, String>> read(
      StatsStore store, List<RecordedNames> sources, Logger logger) {
    return readNoting(store, sources, logger).thenApply(Names::byPlayer);
  }

  /** The names {@link #read} returns, and whether a store was skipped. */
  public static CompletableFuture<Names> readNoting(
      StatsStore store, List<RecordedNames> sources, Logger logger) {
    var fallbacks = new NameFallbacks(sources, logger);
    return fallbacks
        .attempt(store.knownPlayerNames(), Map.of(), "known player names")
        .thenCompose(own ->
            fallbacks
                .fillNoting(own.value())
                .thenApply(
                    names -> new Names(names.byPlayer(), own.worked() && names.everySourceRead())));
  }

  /** {@code own} with a name added for every other player some source can name. */
  public CompletableFuture<Map<UUID, String>> fill(Map<UUID, String> own) {
    return fillNoting(own).thenApply(Names::byPlayer);
  }

  /** What {@link #fill} returns, and whether a source was skipped. */
  public CompletableFuture<Names> fillNoting(Map<UUID, String> own) {
    var reads =
        sources.stream()
            .map(source ->
                attempt(source.recordedNames(), List.<RecordedName>of(), "recorded names"))
            .toList();
    return CompletableFuture.allOf(reads.toArray(CompletableFuture[]::new))
        .thenApply(ignored -> {
          var best = new HashMap<UUID, RecordedName>();
          for (var read : reads) {
            for (var candidate : read.join().value()) {
              if (!candidate.name().isBlank()) {
                best.merge(candidate.player(), candidate, NameFallbacks::newer);
              }
            }
          }
          var names = new HashMap<UUID, String>();
          best.forEach((player, recorded) -> names.put(player, recorded.name()));
          names.putAll(own);
          return new Names(names, reads.stream().allMatch(read -> read.join().worked()));
        });
  }

  private <T> CompletableFuture<Attempt<T>> attempt(
      CompletableFuture<T> read, T empty, String what) {
    return read.thenApply(value -> new Attempt<>(value, true))
        .exceptionally(failure -> {
          logger.warn("Could not read {}: {}", what, failure.getMessage());
          return new Attempt<>(empty, false);
        });
  }

  private static RecordedName newer(RecordedName current, RecordedName candidate) {
    var candidateAt = candidate.recordedAt();
    if (candidateAt == null) {
      return current;
    }
    var currentAt = current.recordedAt();
    return currentAt == null || candidateAt.isAfter(currentAt) ? candidate : current;
  }
}
