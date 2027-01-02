package com.shepherdjerred.thestorm.arena.domain.duel;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Frozen after the last round, before any remaining players are restored. */
public record DuelReport(
    @JsonUnwrapped Venue venue,
    @JsonUnwrapped Outcome outcome,
    @JsonUnwrapped Roster roster,
    List<Event> events) {
  public record Venue(String court, String format, String gear, String kit) {}

  public record Score(int red, int blue, String winner, String reason) {}

  public record Outcome(
      long startedAt, long durationMs, @JsonUnwrapped Score score, List<Round> rounds) {}

  public record Roster(
      UUID host,
      Map<String, String> rules,
      List<Fighter> players,
      @JsonUnwrapped Audience audience) {}

  public record Audience(int spectators, int peakSpectators) {}

  public record Fighter(UUID uuid, String name, String team, Map<String, Double> stats) {}

  public record Round(int round, String winner, long durationMs) {}

  public record Point(int x, int y, int z) {}

  public record Moment(long ms, int round, UUID actor, UUID target) {}

  public record Event(
      @JsonUnwrapped Moment moment,
      @JsonUnwrapped DuelTally.Action action,
      @JsonUnwrapped Point point) {}

  public DuelReport withEvents(List<Event> timeline) {
    return new DuelReport(venue, outcome, roster, timeline);
  }
}
