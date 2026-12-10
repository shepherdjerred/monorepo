package com.shepherdjerred.thestorm.titles.domain;

import com.shepherdjerred.thestorm.core.result.Result;
import java.util.Optional;

/**
 * A legacy player's own wording for the OG title: 1 to {@value #MAX_LENGTH} characters of letters,
 * numbers, single spaces and {@code ' & ! ? . -}. The text is shown as plain text in the title's
 * fixed style, never parsed as formatting.
 *
 * @param value the validated text, without leading or trailing spaces
 */
public record CustomTitleText(String value) {

  public static final int MAX_LENGTH = 16;

  public CustomTitleText {
    var problem = problem(value);
    if (problem.isPresent()) {
      throw new IllegalArgumentException(problem.orElseThrow());
    }
  }

  /** Validates what a player typed, after trimming the ends, with a message to show on failure. */
  public static Result<CustomTitleText, String> parse(String input) {
    var text = input.strip();
    var problem = problem(text);
    if (problem.isPresent()) {
      return Result.err(problem.orElseThrow());
    }
    return Result.ok(new CustomTitleText(text));
  }

  private static Optional<String> problem(String text) {
    if (text.isEmpty()) {
      return Optional.of("Write your title: 1 to " + MAX_LENGTH + " characters.");
    }
    for (int offset = 0; offset < text.length(); ) {
      int codePoint = text.codePointAt(offset);
      if (!allowed(codePoint)) {
        return Optional.of(
            "Titles can use letters, numbers, spaces and ' & ! ? . - only; remove \""
                + new StringBuilder().appendCodePoint(codePoint)
                + "\".");
      }
      offset += Character.charCount(codePoint);
    }
    if (text.length() > MAX_LENGTH) {
      return Optional.of(
          "Titles are at most " + MAX_LENGTH + " characters; that one has " + text.length() + ".");
    }
    if (!text.equals(text.strip())) {
      return Optional.of("Titles cannot start or end with a space.");
    }
    if (text.contains("  ")) {
      return Optional.of("Use single spaces between words.");
    }
    return Optional.empty();
  }

  private static boolean allowed(int codePoint) {
    return (codePoint >= 'a' && codePoint <= 'z')
        || (codePoint >= 'A' && codePoint <= 'Z')
        || (codePoint >= '0' && codePoint <= '9')
        || " '&!?.-".indexOf(codePoint) >= 0;
  }
}
