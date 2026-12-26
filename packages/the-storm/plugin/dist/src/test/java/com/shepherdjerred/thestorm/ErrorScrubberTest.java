package com.shepherdjerred.thestorm;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.json.JsonMapper;

/** Holds the scrubber to {@code scrub-cases.json}, which every language's copy must pass. */
final class ErrorScrubberTest {
  private record TextCase(String name, String input, String output) {}

  private record KeyCases(List<String> secret, List<String> plain) {}

  private record Cases(List<TextCase> text, KeyCases keys) {}

  private static Cases sharedCases() throws IOException {
    try (var input = ErrorScrubberTest.class.getResourceAsStream("/scrub-cases.json")) {
      return JsonMapper.shared().readValue(Objects.requireNonNull(input), Cases.class);
    }
  }

  @Test
  void passesTheSharedTextCases() throws IOException {
    assertThat(sharedCases().text())
        .isNotEmpty()
        .allSatisfy(example -> {
          assertThat(ErrorScrubber.scrubText(example.input()))
              .as(example.name())
              .isEqualTo(example.output());
          assertThat(ErrorScrubber.scrubText(example.output()))
              .as(example.name())
              .isEqualTo(example.output());
        });
  }

  @Test
  void passesTheSharedKeyCases() throws IOException {
    var keys = sharedCases().keys();
    assertThat(keys.secret()).isNotEmpty().allMatch(ErrorScrubber::isSecretKey);
    assertThat(keys.plain()).isNotEmpty().noneMatch(ErrorScrubber::isSecretKey);
  }

  @Test
  void scrubsNestedFieldsAndBoundsTheirDepth() {
    Object deep = "leaf";
    for (var level = 0; level < 12; level++) {
      deep = List.of(deep);
    }
    var scrubbed =
        ErrorScrubber.scrubFields(
            Map.of(
                "token", Map.of("any", 1),
                "list", List.of("Bearer abc", 3),
                "deep", deep));
    assertThat(scrubbed)
        .containsEntry("token", "[REDACTED]")
        .containsEntry("list", List.of("Bearer [REDACTED]", 3));
    assertThat(String.valueOf(scrubbed.get("deep"))).contains("[truncated]");
  }

  @Test
  void cutsLongTextBetweenCharacters() {
    assertThat(ErrorScrubber.scrubText("a" + "😀".repeat(5000))).endsWith("😀… [truncated]");
  }

  @ParameterizedTest
  @ValueSource(strings = {"a=", "a", "password=\\\""})
  void scansHostileTextOnce(String part) {
    assertThat(ErrorScrubber.scrubAssignments(part.repeat(200_000 / part.length()))).isNotEmpty();
  }
}
