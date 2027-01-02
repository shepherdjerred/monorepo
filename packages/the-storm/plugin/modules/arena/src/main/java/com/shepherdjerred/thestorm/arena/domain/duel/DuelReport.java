package com.shepherdjerred.thestorm.arena.domain.duel;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Frozen after the last round, before any remaining players are restored. */
public record DuelReport(Venue venue, Outcome outcome, Roster roster, List<Event> events) {
  public record Venue(String court, String format, String gear, String kit) {}

  public record Score(int red, int blue, String winner, String reason) {}

  public record Outcome(long startedAt, long durationMs, Score score, List<Round> rounds) {}

  public record Roster(
      UUID host, Map<String, String> rules, List<Fighter> players, Audience audience) {}

  public record Audience(int spectators, int peakSpectators) {}

  public record Fighter(UUID uuid, String name, String team, Map<String, Double> stats) {}

  public record Round(int round, String winner, long durationMs) {}

  public record Point(int x, int y, int z) {}

  public record Moment(long ms, int round, UUID actor, UUID target) {}

  public record Event(Moment moment, DuelTally.Action action, Point point) {}

  public DuelReport withEvents(List<Event> timeline) {
    return new DuelReport(venue, outcome, roster, timeline);
  }
}
