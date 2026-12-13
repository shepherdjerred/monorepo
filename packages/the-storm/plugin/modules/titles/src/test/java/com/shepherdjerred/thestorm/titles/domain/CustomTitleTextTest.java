package com.shepherdjerred.thestorm.titles.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.result.Result;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class CustomTitleTextTest {

  @Test
  void acceptsAllowedTextAndTrimsTheEnds() {
    assertThat(CustomTitleText.parse("  Old Guard  ")).isEqualTo(ok("Old Guard"));
    assertThat(CustomTitleText.parse("a")).isEqualTo(ok("a"));
    assertThat(CustomTitleText.parse("Since '12 & on!?")).isEqualTo(ok("Since '12 & on!?"));
    assertThat(CustomTitleText.parse("Mr. Build-It")).isEqualTo(ok("Mr. Build-It"));
  }

  @Test
  void acceptsExactlySixteenCharactersAndRejectsSeventeen() {
    assertThat(CustomTitleText.parse("abcdefghijklmnop")).isEqualTo(ok("abcdefghijklmnop"));
    assertThat(CustomTitleText.parse("abcdefghijklmnopq"))
        .isEqualTo(err("Titles are at most 16 characters; that one has 17."));
  }

  @Test
  void rejectsEmptyAndBlankText() {
    assertThat(CustomTitleText.parse("")).isEqualTo(err("Write your title: 1 to 16 characters."));
    assertThat(CustomTitleText.parse("   "))
        .isEqualTo(err("Write your title: 1 to 16 characters."));
  }

  @Test
  void rejectsRepeatedSpaces() {
    assertThat(CustomTitleText.parse("Old  Guard"))
        .isEqualTo(err("Use single spaces between words."));
  }

  @ParameterizedTest
  @ValueSource(strings = {"<red>x", "x</red>", "<hover:show_text:'hi'>x", "back\\slash", "a:b"})
  void rejectsFormattingAndEscapeCharacters(String input) {
    var parsed = CustomTitleText.parse(input);
    assertThat(parsed).isInstanceOf(Result.Err.class);
    assertThat(((Result.Err<CustomTitleText, String>) parsed).error())
        .startsWith("Titles can use letters, numbers, spaces and ' & ! ? . - only; remove \"");
  }

  @Test
  void namesTheFirstDisallowedCharacterIncludingUnicode() {
    assertThat(CustomTitleText.parse("<red>x"))
        .isEqualTo(
            err("Titles can use letters, numbers, spaces and ' & ! ? . - only; remove \"<\"."));
    assertThat(CustomTitleText.parse("café"))
        .isEqualTo(
            err("Titles can use letters, numbers, spaces and ' & ! ? . - only; remove \"é\"."));
    assertThat(CustomTitleText.parse("OG 🔥"))
        .isEqualTo(
            err(
                "Titles can use letters, numbers, spaces and ' & ! ? . - only; remove"
                    + " \"🔥\"."));
    assertThat(CustomTitleText.parse("tab\there")).isInstanceOf(Result.Err.class);
    assertThat(CustomTitleText.parse("§cRed")).isInstanceOf(Result.Err.class);
  }

  @Test
  void theConstructorEnforcesTheSameRules() {
    assertThat(new CustomTitleText("Old Guard").value()).isEqualTo("Old Guard");
    assertThatThrownBy(() -> new CustomTitleText(" padded"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new CustomTitleText("<b>x</b>"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  private static Result<CustomTitleText, String> ok(String text) {
    return Result.ok(new CustomTitleText(text));
  }

  private static Result<CustomTitleText, String> err(String message) {
    return Result.err(message);
  }
}
