package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.List;

/** What the checks found: facts to read, and problems that must not be there. */
public final class Report {
  private final List<String> facts = new ArrayList<>();
  private final List<String> problems = new ArrayList<>();

  void fact(String fact) {
    facts.add(fact);
  }

  void problem(String problem) {
    problems.add(problem);
  }

  /** Notes a count that should be 0. */
  void none(String what, long count) {
    if (count == 0) fact("no " + what);
    else problem(count + " " + what);
  }

  void require(boolean holds, String problem) {
    if (!holds) problem(problem);
  }

  void add(Report other) {
    facts.addAll(other.facts);
    problems.addAll(other.problems);
  }

  /** What is true of the world. */
  public List<String> facts() {
    return List.copyOf(facts);
  }

  /** Empty for a sound world. */
  public List<String> problems() {
    return List.copyOf(problems);
  }
}
