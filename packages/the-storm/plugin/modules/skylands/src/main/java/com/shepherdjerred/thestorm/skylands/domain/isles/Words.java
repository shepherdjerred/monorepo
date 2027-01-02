package com.shepherdjerred.thestorm.skylands.domain.isles;

/** Reads the words of a text one at a time. Anything unexpected is an error. */
final class Words {
  private final String text;
  private int at;

  Words(String text) {
    this.text = text;
  }

  /** Whether any word is left. */
  boolean more() {
    while (at < text.length() && text.charAt(at) <= ' ') at++;
    return at < text.length();
  }

  String next() {
    if (!more()) throw new IllegalArgumentException("Text ends early");
    var from = at;
    while (at < text.length() && text.charAt(at) > ' ') at++;
    return text.substring(from, at);
  }

  /** Whether this is the next word. It is not taken. */
  boolean follows(String word) {
    if (!more() || !text.startsWith(word, at)) return false;
    var after = at + word.length();
    return after == text.length() || text.charAt(after) <= ' ';
  }

  void expect(String word) {
    var found = next();
    if (!found.equals(word)) {
      throw new IllegalArgumentException("Expected " + word + " at " + at + ": " + found);
    }
  }

  /** Nothing may follow. */
  void end() {
    if (more()) throw new IllegalArgumentException("Text goes on at " + at);
  }

  int integer() {
    return Integer.parseInt(next());
  }

  /** How many of something follow. */
  int count(String word) {
    expect(word);
    var count = integer();
    if (count < 0) throw new IllegalArgumentException("Negative count at " + at);
    return count;
  }

  long longer() {
    return Long.parseLong(next());
  }

  double decimal() {
    return Double.parseDouble(next());
  }

  Spot spot() {
    return new Spot(integer(), integer(), integer());
  }

  /** Takes each run of equal values. */
  @FunctionalInterface
  interface Run {
    void at(int from, int to, int value);
  }

  /** Reads runs such as {@code 7*12}, {@code 7} or {@code -*3} until so many cells are filled. */
  void runs(int cells, int empty, Run run) {
    for (var from = 0; from < cells; ) {
      var word = next();
      var star = word.indexOf('*');
      var value = star < 0 ? word : word.substring(0, star);
      var to = from + (star < 0 ? 1 : Integer.parseInt(word.substring(star + 1)));
      if (to <= from || to > cells) throw new IllegalArgumentException("Bad run at " + at);
      run.at(from, to, value.equals("-") ? empty : Integer.parseInt(value));
      from = to;
    }
  }
}
