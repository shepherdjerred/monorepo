package com.shepherdjerred.thestorm.core.text;

import java.util.List;

/**
 * What fits on a written book's page. Minecraft 26.3's book screen word-wraps each line to {@link
 * #LINE_WIDTH} pixels and draws at most {@link #PAGE_LINES} lines, silently dropping the rest.
 */
public final class BookFont {

  /** The width of a page's text, in pixels. */
  public static final int LINE_WIDTH = 114;

  /** The lines a page draws. */
  public static final int PAGE_LINES = 128 / 9;

  /** The widest advance of a glyph outside ASCII; assuming it never overfills a page. */
  private static final int WIDEST = 9;

  private static final int USUAL = 6;

  /** The ASCII glyphs that are not {@link #USUAL} pixels wide. */
  private static final List<Group> GROUPS =
      List.of(
          new Group("!',.:;i|", 2),
          new Group("`l", 3),
          new Group(" \"()*I[]t{}", 4),
          new Group("<>fk", 5),
          new Group("@~", 7));

  private record Group(String glyphs, int advance) {}

  private BookFont() {}

  /** How far {@code codePoint} moves the pen, from the vanilla {@code ascii.png} glyphs. */
  public static int advance(int codePoint) {
    if (codePoint < ' ' || codePoint > '~') {
      return WIDEST;
    }
    for (var group : GROUPS) {
      if (group.glyphs().indexOf(codePoint) >= 0) {
        return group.advance();
      }
    }
    return USUAL;
  }
}
