package com.shepherdjerred.thestorm.landmarks.domain.puzzle;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Random;
import java.util.random.RandomGenerator;

/**
 * A question with one right answer.
 *
 * @param answers in the order they are shown
 * @param right which of them it is
 */
public record Riddle(String question, List<String> answers, int right) {
  private static final int ANSWERS = 4;

  public Riddle {
    answers = List.copyOf(answers);
    Checks.that(new HashSet<>(answers).size() == ANSWERS, "a riddle needs four different answers");
    Checks.that(right >= 0 && right < ANSWERS, "the right answer is one of them");
  }

  /**
   * Reads a line of the copy file.
   *
   * @param text {@code question = right | wrong | wrong | wrong}
   */
  public static Riddle parse(String text, RandomGenerator random) {
    var halves = text.split(" = ", -1);
    Checks.that(halves.length == 2, "expected question = answers: " + text);
    var answers = new ArrayList<>(List.of(halves[1].split(" \\| ", -1)));
    var right = answers.getFirst();
    Collections.shuffle(answers, Random.from(random));
    return new Riddle(halves[0], answers, answers.indexOf(right));
  }
}
