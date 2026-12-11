package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Standard competition ranking ("1224"): tied scores share a rank and the next rank skips past
 * them, so a tie never pushes anyone out of a prize they matched. Scores of zero are not ranked.
 */
public final class ContestRanking {

  private ContestRanking() {}

  /** A player's place. */
  public record Standing(UUID player, long score, int rank) {}

  /** A prize earned by one standing. */
  public record Award(Standing standing, Prize prize) {}

  /** Every positive score, best first; equal scores share a rank and sort by player id. */
  public static List<Standing> rank(Map<UUID, Long> scores) {
    var ordered =
        scores.entrySet().stream()
            .filter(entry -> entry.getValue() > 0)
            .sorted(
                Map.Entry.<UUID, Long>comparingByValue(Comparator.reverseOrder())
                    .thenComparing(Map.Entry.comparingByKey()))
            .toList();
    var standings = new ArrayList<Standing>(ordered.size());
    for (var index = 0; index < ordered.size(); index++) {
      var entry = ordered.get(index);
      var rank =
          index > 0 && standings.getLast().score() == entry.getValue()
              ? standings.getLast().rank()
              : index + 1;
      standings.add(new Standing(entry.getKey(), entry.getValue(), rank));
    }
    return List.copyOf(standings);
  }

  /** The prize for each standing whose rank a prize covers. */
  public static List<Award> awards(List<Standing> standings, List<Prize> prizes) {
    return standings.stream()
        .flatMap(
            standing -> prize(prizes, standing.rank()).map(p -> new Award(standing, p)).stream())
        .toList();
  }

  private static Optional<Prize> prize(List<Prize> prizes, int rank) {
    return prizes.stream().filter(prize -> prize.covers(rank)).findFirst();
  }
}
