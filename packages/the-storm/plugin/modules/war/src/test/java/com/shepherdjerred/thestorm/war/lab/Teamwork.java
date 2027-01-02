package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.war.domain.Cause;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;

/** How well the squads of a battle kept together, both sides' as one. */
record Teamwork(List<Notes> sides, Optional<Guest.Company> company) {

  /**
   * What was seen of one side.
   *
   * @param gaps for each push, the seconds between its first and its last going in
   * @param pushes how the pushes went
   * @param changes how steady the orders were
   */
  record Notes(List<Double> gaps, Pushes pushes, Changes changes) {}

  /**
   * How pushes went.
   *
   * @param all how many there were
   * @param feeding how many went on with under half a squad
   */
  record Pushes(int all, int feeding) {}

  /**
   * How often automatons were given another order, whatever its squad did to carry one out.
   *
   * @param causes how often for each reason
   * @param minutes how long automatons had orders, added up
   */
  record Changes(Map<Cause, Integer> causes, double minutes) {}

  static Teamwork of(Collection<Observer> observers) {
    return new Teamwork(observers.stream().map(Observer::notes).toList(), Optional.empty());
  }

  /** The same with what company {@code guest} had, if there was one, who heard {@code calls}. */
  Teamwork with(Optional<Guest> guest, int calls) {
    return new Teamwork(sides, guest.map(player -> player.company(calls)));
  }

  Map<String, Object> scores() {
    var scores = new LinkedHashMap<String, Object>();
    var minutes = sides.stream().mapToDouble(notes -> notes.changes().minutes()).sum();
    scores.put("Pushes", sides.stream().mapToInt(notes -> notes.pushes().all()).sum());
    scores.put("Arrival gap (s)", gap());
    scores.put(
        "Under half pushes", sides.stream().mapToInt(notes -> notes.pushes().feeding()).sum());
    scores.put("Orders a minute", rate(Set.of(Cause.values()), minutes));
    scores.put(
        "Broken off a minute",
        rate(
            Arrays.stream(Cause.values())
                .filter(cause -> !cause.done())
                .collect(Collectors.toUnmodifiableSet()),
            minutes));
    for (var cause : Cause.values()) scores.put(cause.name(), rate(Set.of(cause), minutes));
    company.ifPresent(had -> scores.putAll(had.scores()));
    return scores;
  }

  /** The median gap between a push's first and last going in, in seconds. */
  private double gap() {
    var gaps = sides.stream().flatMap(notes -> notes.gaps().stream()).sorted().toList();
    return gaps.isEmpty() ? 0 : Scorecard.round(gaps.get(gaps.size() / 2));
  }

  /** How often an automaton got another order for one of {@code causes}, a minute. */
  private double rate(Set<Cause> causes, double minutes) {
    var times =
        sides.stream()
            .flatMap(notes -> notes.changes().causes().entrySet().stream())
            .filter(entry -> causes.contains(entry.getKey()))
            .mapToInt(Map.Entry::getValue)
            .sum();
    return minutes > 0 ? Scorecard.round(times / minutes) : 0;
  }
}
