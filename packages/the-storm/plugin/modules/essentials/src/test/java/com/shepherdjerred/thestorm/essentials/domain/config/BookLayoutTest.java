package com.shepherdjerred.thestorm.essentials.domain.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.essentials.domain.kit.BookContent;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * A written book page shows only what fits: Minecraft 26.3's book screen word-wraps each line to
 * 114 pixels and draws at most 14 lines (128 / 9), silently dropping the rest. These tests wrap the
 * shipped books with the vanilla ASCII font's advance widths so a page that would lose its last
 * lines fails here instead of in game.
 */
final class BookLayoutTest {

  private static final int TEXT_WIDTH = 114;
  private static final int VISIBLE_LINES = 128 / 9;

  /** The MiniMessage tags the shipped books use; anything else is literal text. */
  private static final Pattern TAG =
      Pattern.compile("<(/?)(b|bold|u|dark_aqua|click:[^>]*|click)>");

  @Test
  void everyWelcomeBookPageFitsOnScreen() throws IOException {
    var guide = EssentialsConfigTest.parsed(EssentialsConfigTest.shipped()).kits().guide();
    assertFits(guide);
  }

  @Test
  void everyRulesPageFitsOnScreen() throws IOException {
    assertFits(EssentialsConfigTest.parsed(EssentialsConfigTest.shipped()).rules());
  }

  @Test
  void aLongLineWrapsAtTheLastSpaceThatFits() {
    assertThat(render("/sethome saves a home. /home takes you back."))
        .containsExactly("/sethome saves a", "home. /home takes you", "back.");
    assertThat(render("<b>Protect your home</b>")).containsExactly("Protect your home");
  }

  private static void assertFits(BookContent book) {
    for (var page = 0; page < book.pages().size(); page++) {
      var rendered = book.pages().get(page).lines().flatMap(line -> render(line).stream()).toList();
      assertThat(rendered)
          .as("%s page %d as rendered", book.title(), page + 1)
          .hasSizeLessThanOrEqualTo(VISIBLE_LINES);
    }
  }

  /** One visible character and the pixels it advances the pen. */
  private record Glyph(char character, int advance) {}

  /** Greedy word wrap matching the client's splitter: break at the last space, else mid-word. */
  private static List<String> render(String line) {
    var glyphs = glyphs(line);
    var lines = new ArrayList<String>();
    var start = 0;
    var width = 0;
    var lastSpace = -1;
    for (var i = 0; i < glyphs.size(); i++) {
      var glyph = glyphs.get(i);
      if (width + glyph.advance() > TEXT_WIDTH && glyph.character() != ' ') {
        var breakAtSpace = lastSpace >= start;
        lines.add(text(glyphs, start, breakAtSpace ? lastSpace : i));
        start = breakAtSpace ? lastSpace + 1 : i;
        width = width(glyphs, start, i);
        lastSpace = -1;
      }
      if (glyph.character() == ' ') {
        lastSpace = i;
      }
      width += glyph.advance();
    }
    lines.add(text(glyphs, start, glyphs.size()));
    return lines;
  }

  /** Strips the MiniMessage tags, keeping each visible character's bold-aware advance. */
  private static List<Glyph> glyphs(String line) {
    var glyphs = new ArrayList<Glyph>();
    var bold = false;
    var matcher = TAG.matcher(line);
    var position = 0;
    while (matcher.find()) {
      addGlyphs(glyphs, line.substring(position, matcher.start()), bold);
      var name = matcher.group(2);
      if (name.equals("b") || name.equals("bold")) {
        bold = matcher.group(1).isEmpty();
      }
      position = matcher.end();
    }
    addGlyphs(glyphs, line.substring(position), bold);
    return glyphs;
  }

  private static void addGlyphs(List<Glyph> glyphs, String text, boolean bold) {
    for (var i = 0; i < text.length(); i++) {
      var c = text.charAt(i);
      glyphs.add(new Glyph(c, advance(c, bold)));
    }
  }

  private static String text(List<Glyph> glyphs, int from, int to) {
    var text = new StringBuilder();
    glyphs.subList(from, to).forEach(glyph -> text.append(glyph.character()));
    return text.toString();
  }

  private static int width(List<Glyph> glyphs, int from, int to) {
    return glyphs.subList(from, to).stream().mapToInt(Glyph::advance).sum();
  }

  /** Advance widths from Minecraft 26.3's ascii.png glyphs, plus one pixel when bold. */
  private static int advance(char c, boolean bold) {
    if (c < ' ' || c > '~') {
      throw new IllegalArgumentException("No vanilla ASCII width for U+%04X".formatted((int) c));
    }
    int base;
    if ("!',.:;i|".indexOf(c) >= 0) {
      base = 2;
    } else if ("`l".indexOf(c) >= 0) {
      base = 3;
    } else if (" \"()*I[]t{}".indexOf(c) >= 0) {
      base = 4;
    } else if ("<>fk".indexOf(c) >= 0) {
      base = 5;
    } else if ("@~".indexOf(c) >= 0) {
      base = 7;
    } else {
      base = 6;
    }
    return bold ? base + 1 : base;
  }
}
