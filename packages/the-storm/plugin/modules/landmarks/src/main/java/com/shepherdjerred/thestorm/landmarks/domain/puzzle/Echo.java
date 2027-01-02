package com.shepherdjerred.thestorm.landmarks.domain.puzzle;

import java.util.ArrayList;
import java.util.List;
import java.util.random.RandomGenerator;

/** Notes that a player has to repeat. Each round is as long as the settings say. */
public final class Echo {

  /** What a note of the player did. */
  public enum Heard {
    RIGHT,
    WRONG,
    /** The round is complete, and a longer one follows. */
    ROUND,
    /** That was the last round. */
    DONE
  }

  private final List<Integer> rounds;
  private final int marks;
  private final RandomGenerator random;
  private List<Integer> notes;
  private int round;
  private int next;

  /**
   * Chooses the first round.
   *
   * @param rounds how many notes each round has
   * @param marks how many different notes there are
   */
  public Echo(List<Integer> rounds, int marks, RandomGenerator random) {
    this.rounds = List.copyOf(rounds);
    this.marks = marks;
    this.random = random;
    notes = compose();
  }

  /** The same note never comes twice in a row: nobody could show that by standing on a mark. */
  private List<Integer> compose() {
    var chosen = new ArrayList<Integer>();
    while (chosen.size() < rounds.get(round)) {
      var note = random.nextInt(marks);
      if (chosen.isEmpty() || chosen.getLast() != note) chosen.add(note);
    }
    return List.copyOf(chosen);
  }

  public List<Integer> notes() {
    return notes;
  }

  /** How much of it is done, 0 to 1. */
  public double progress() {
    return (round + (double) next / notes.size()) / rounds.size();
  }

  /** The player rang a mark. A wrong one starts the round again. */
  public Heard ring(int mark) {
    if (notes.get(next) != mark) {
      next = 0;
      return Heard.WRONG;
    }
    next++;
    if (next < notes.size()) return Heard.RIGHT;
    next = 0;
    round++;
    if (round == rounds.size()) {
      round = rounds.size() - 1;
      next = notes.size();
      return Heard.DONE;
    }
    notes = compose();
    return Heard.ROUND;
  }
}
