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

  /** The stats module's own names, filled from {@code sources}. */
  public static CompletableFuture<Map<UUID, String>> read(
      StatsStore store, List<RecordedNames> sources, Logger logger) {
    var own =
        store
            .knownPlayerNames()
            .exceptionally(failure -> {
              logger.warn("Could not read known player names: {}", failure.getMessage());
              return Map.of();
            });
    return own.thenCompose(new NameFallbacks(sources, logger)::fill);
  }

  /** {@code own} with a name added for every other player some source can name. */
  public CompletableFuture<Map<UUID, String>> fill(Map<UUID, String> own) {
    var reads =
        sources.stream()
            .map(source ->
                source
                    .recordedNames()
                    .exceptionally(failure -> {
                      logger.warn("Could not read recorded names: {}", failure.getMessage());
                      return List.of();
                    }))
            .toList();
    return CompletableFuture.allOf(reads.toArray(CompletableFuture[]::new))
        .thenApply(ignored -> {
          var best = new HashMap<UUID, RecordedName>();
          for (var read : reads) {
            for (var candidate : read.join()) {
              if (!candidate.name().isBlank()) {
                best.merge(candidate.player(), candidate, NameFallbacks::newer);
              }
            }
          }
          var names = new HashMap<UUID, String>();
          best.forEach((player, recorded) -> names.put(player, recorded.name()));
          names.putAll(own);
          return Map.copyOf(names);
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
