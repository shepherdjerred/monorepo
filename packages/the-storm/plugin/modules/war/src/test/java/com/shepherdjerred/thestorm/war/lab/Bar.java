package com.shepherdjerred.thestorm.war.lab;

import java.util.List;
import java.util.Locale;

/**
 * Something the plan wants of the bots, and what they did.
 *
 * @param measure what is measured
 * @param wanted what the plan asks for
 * @param measured what it was
 * @param verdict whether that will do
 */
record Bar(String measure, String wanted, String measured, Verdict verdict) {

  /** How a bar went. */
  enum Verdict {
    PASS,
    MISS,
    /** The lab cannot tell, or the plan asks for nothing yet. */
    OPEN;

    static Verdict of(boolean passed) {
      return passed ? PASS : MISS;
    }
  }

  /** Numbers of which the middle and the worst count; a bigger one is worse. */
  record Spread(List<Double> values) {

    Spread {
      values = values.stream().sorted().toList();
    }

    /** With an even number of them, the worse of the two in the middle. */
    double median() {
      return values.isEmpty() ? Double.POSITIVE_INFINITY : values.get(values.size() / 2);
    }

    double worst() {
      return values.isEmpty() ? Double.POSITIVE_INFINITY : values.getLast();
    }

    /** Both, each as {@code format} has it. */
    String say(String format) {
      if (values.isEmpty()) return "none to measure";
      return "median "
          + String.format(Locale.ROOT, format, median())
          + ", worst "
          + String.format(Locale.ROOT, format, worst());
    }
  }

  private List<String> cells() {
    return List.of(measure, wanted, measured, verdict.name());
  }

  /** {@code bars} as a Markdown table. */
  static String table(List<Bar> bars) {
    var table = new StringBuilder("| Measure | Bar | Measured | |\n| --- | --- | --- | --- |\n");
    for (var bar : bars) {
      table.append("| ").append(String.join(" | ", bar.cells())).append(" |\n");
    }
    return table.toString();
  }
}
