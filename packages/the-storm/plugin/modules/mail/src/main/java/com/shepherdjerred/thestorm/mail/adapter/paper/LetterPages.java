package com.shepherdjerred.thestorm.mail.adapter.paper;

import com.shepherdjerred.thestorm.core.text.BookFont;
import java.util.ArrayList;
import java.util.List;

/**
 * Splits a letter into book pages at the places a reader expects: between paragraphs when the next
 * one fits whole on a fresh page, otherwise between lines, and inside a word only when the word is
 * wider than a line.
 */
final class LetterPages {

  private static final String PARAGRAPH = "\n\n";

  /**
   * One line as the book draws it.
   *
   * @param text what it shows
   * @param before what joins it to the line above: a space or nothing where the book wraps, or the
   *     letter's own line break
   */
  private record Line(String text, String before) {}

  private final List<String> pages = new ArrayList<>();
  private final StringBuilder page = new StringBuilder();
  private int used;

  private LetterPages() {}

  /** The pages of {@code letter}, in order; every page fits on screen. */
  static List<String> of(String letter) {
    var pages = new LetterPages();
    for (var paragraph : letter.strip().split("\\n\\s*\\n", -1)) {
      pages.add(lines(paragraph));
    }
    pages.turn();
    return List.copyOf(pages.pages);
  }

  private void add(List<Line> paragraph) {
    var fitsHere = used + 1 + paragraph.size() <= BookFont.PAGE_LINES;
    var fitsAlone = paragraph.size() <= BookFont.PAGE_LINES;
    if (used > 0 && !fitsHere && (fitsAlone || used + 1 >= BookFont.PAGE_LINES)) {
      turn();
    }
    if (used > 0) {
      page.append(PARAGRAPH);
      used++;
    }
    var first = true;
    for (var line : paragraph) {
      if (used == BookFont.PAGE_LINES) {
        turn();
      } else if (!first) {
        page.append(line.before());
      }
      page.append(line.text());
      used++;
      first = false;
    }
  }

  /** Finishes the current page, if anything is on it. */
  private void turn() {
    if (used > 0) {
      pages.add(page.toString());
      page.setLength(0);
      used = 0;
    }
  }

  private static List<Line> lines(String paragraph) {
    var lines = new ArrayList<Line>();
    for (var written : paragraph.split("\n", -1)) {
      wrap(written, lines);
    }
    return lines;
  }

  private static void wrap(String text, List<Line> into) {
    var before = "\n";
    var start = 0;
    var end = lineEnd(text, start);
    while (end < text.length()) {
      into.add(new Line(text.substring(start, end), before));
      var atSpace = text.charAt(end) == ' ';
      before = atSpace ? " " : "";
      start = atSpace ? end + 1 : end;
      end = lineEnd(text, start);
    }
    into.add(new Line(text.substring(start), before));
  }

  /** Where the book screen ends the line from {@code start}: the last space, else mid-word. */
  private static int lineEnd(String text, int start) {
    var width = 0;
    var space = -1;
    for (var i = start; i < text.length(); i += Character.charCount(text.codePointAt(i))) {
      var codePoint = text.codePointAt(i);
      width += BookFont.advance(codePoint);
      if (codePoint == ' ') {
        space = i;
      } else if (width > BookFont.LINE_WIDTH) {
        return space >= start ? space : i;
      }
    }
    return text.length();
  }
}
