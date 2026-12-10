package com.shepherdjerred.thestorm.core.commands;

import java.util.Locale;

/**
 * One usage line of a command.
 *
 * @param syntax the full command as typed, starting with {@code /}, such as {@code /home [name]}
 * @param does what that form does, as a short sentence
 */
public record CommandUsage(String syntax, String does) {

  public CommandUsage {
    if (!syntax.startsWith("/") || syntax.isBlank() || !syntax.strip().equals(syntax))
      throw new IllegalArgumentException("syntax must start with / and have no outer spaces");
    if (does.isBlank()) throw new IllegalArgumentException("does must not be blank");
  }

  /** The command label this line starts with, such as {@code home} for {@code /home [name]}. */
  public String label() {
    return syntax.substring(1).split(" ", 2)[0].toLowerCase(Locale.ROOT);
  }

  /**
   * The literal words before the first argument placeholder, for click-to-suggest: {@code /camp
   * invite <player>} suggests {@code /camp invite }.
   */
  public String suggestion() {
    var words = syntax.split(" ", -1);
    var typed = new StringBuilder();
    for (var word : words) {
      if (word.startsWith("<") || word.startsWith("[") || word.contains("|")) {
        return typed.append(' ').toString();
      }
      if (!typed.isEmpty()) typed.append(' ');
      typed.append(word);
    }
    return typed.toString();
  }
}
