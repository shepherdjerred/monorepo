package com.shepherdjerred.thestorm.mail.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.text.BookFont;
import java.util.List;
import org.junit.jupiter.api.Test;

final class LetterPagesTest {

  /** Nineteen six-pixel letters fill a 114-pixel line exactly. */
  private static final String FULL_LINE = "a".repeat(19);

  @Test
  void aShortLetterIsOnePage() {
    assertThat(LetterPages.of("Hello there.")).containsExactly("Hello there.");
  }

  @Test
  void aLongParagraphTurnsThePageBetweenWords() {
    var word = "abcdefghij";
    var letter = String.join(" ", java.util.Collections.nCopies(60, word));

    var pages = LetterPages.of(letter);

    assertThat(pages).hasSizeGreaterThan(1);
    assertThat(pages).allSatisfy(page -> assertThat(page.split(" ")).containsOnly(word));
    assertThat(String.join(" ", pages)).isEqualTo(letter);
  }

  @Test
  void aParagraphThatDoesNotFitStartsOnAFreshPage() {
    var first = lines(8);
    var second = lines(7);

    assertThat(LetterPages.of(first + "\n\n" + second)).containsExactly(first, second);
  }

  @Test
  void paragraphsThatFitTogetherShareAPage() {
    var letter = lines(7) + "\n\n" + lines(6);

    assertThat(LetterPages.of(letter)).containsExactly(letter);
  }

  @Test
  void aParagraphLongerThanAPageFillsTheRoomLeft() {
    var pages = LetterPages.of("Hi.\n\n" + lines(20));

    assertThat(pages)
        .containsExactly(
            "Hi.\n\n" + lines(BookFont.PAGE_LINES - 2), lines(22 - BookFont.PAGE_LINES));
  }

  @Test
  void aWordWiderThanALineIsSplitWithoutLosingAnyOfIt() {
    var letter = "\uD83D\uDE00".repeat(400);

    var pages = LetterPages.of(letter);

    assertThat(String.join("", pages)).isEqualTo(letter);
    assertThat(pages.getFirst().codePointCount(0, pages.getFirst().length()))
        .isEqualTo(BookFont.LINE_WIDTH / 9 * BookFont.PAGE_LINES);
  }

  private static String lines(int count) {
    return String.join(" ", java.util.Collections.nCopies(count, FULL_LINE));
  }

  @Test
  void theLettersOwnLineBreaksAreKept() {
    assertThat(LetterPages.of("One\nTwo\n \nThree")).isEqualTo(List.of("One\nTwo\n\nThree"));
  }
}
