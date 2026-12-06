package com.shepherdjerred.thestorm.discord.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Optional;

/**
 * Pure retention policy rules: who qualifies for a first-session welcome, which Global chat lines
 * should be forwarded to the host's Discord DM, and how the host's Discord DM messages are parsed.
 */
public final class HostWatchPolicy {

  /** Parsed command or Global chat reply sent by the host in Discord DM. */
  public sealed interface DmAction
      permits DmAction.Away, DmAction.Back, DmAction.Auto, DmAction.Status, DmAction.Say {
    record Away() implements DmAction {}

    record Back() implements DmAction {}

    record Auto() implements DmAction {}

    record Status() implements DmAction {}

    record Say(String text) implements DmAction {}
  }

  private HostWatchPolicy() {}

  /** Inputs describing a joining player's history for welcome eligibility. */
  public record JoinEligibility(
      boolean hasPlayedBefore,
      Optional<Instant> firstSeen,
      Optional<Instant> welcomedAt,
      long playtimeMinutes,
      Instant now) {}

  /** Configured thresholds for welcoming unwelcomed quick-rejoin players. */
  public record WelcomeRules(Duration unwelcomedRejoinWindow, int maxPlaytimeMinutes) {}

  /**
   * Whether a joining player should receive a first-session LLM welcome.
   *
   * <p>Brand-new players always qualify. Players who joined and left before receiving a welcome (or
   * who first joined during sleeping hours) still qualify if they rejoin within {@code
   * unwelcomedRejoinWindow} and have accumulated less than {@code maxPlaytimeMinutes} of playtime.
   */
  public static boolean shouldWelcome(JoinEligibility join, WelcomeRules rules) {
    if (join.welcomedAt().isPresent()) {
      return false;
    }
    if (!join.hasPlayedBefore()) {
      return true;
    }
    if (join.firstSeen().isEmpty()) {
      return false;
    }
    if (join.playtimeMinutes() >= rules.maxPlaytimeMinutes()) {
      return false;
    }
    var elapsed = Duration.between(join.firstSeen().orElseThrow(), join.now());
    return !elapsed.isNegative() && elapsed.compareTo(rules.unwelcomedRejoinWindow()) <= 0;
  }

  /** Whether {@code watchUntil} is still active at {@code now}. */
  public static boolean isWatched(Optional<Instant> watchUntil, Instant now) {
    return watchUntil.isPresent() && now.isBefore(watchUntil.orElseThrow());
  }

  /**
   * Whether a Global chat line mentions the host by any configured keyword (case-insensitive word
   * or token match so substrings inside unrelated words do not false-positive).
   */
  public static boolean mentionsHost(String message, List<String> keywords) {
    if (message.isBlank() || keywords.isEmpty()) {
      return false;
    }
    var lower = message.toLowerCase(Locale.ROOT);
    for (var keyword : keywords) {
      if (keyword.isBlank()) continue;
      if (containsWord(lower, keyword.toLowerCase(Locale.ROOT))) {
        return true;
      }
    }
    return false;
  }

  private static boolean containsWord(String text, String word) {
    var index = 0;
    while ((index = text.indexOf(word, index)) >= 0) {
      var startOk = index == 0 || !Character.isLetterOrDigit(text.charAt(index - 1));
      var end = index + word.length();
      var endOk = end == text.length() || !Character.isLetterOrDigit(text.charAt(end));
      if (startOk && endOk) {
        return true;
      }
      index = end;
    }
    return false;
  }

  /** Parses a Discord DM sent by the host into either a control command or a Global chat reply. */
  public static Optional<DmAction> parseDm(String rawContent) {
    var trimmed = DiscordText.clean(rawContent);
    if (trimmed.isEmpty()) {
      return Optional.empty();
    }
    return switch (trimmed.toLowerCase(Locale.ROOT)) {
      case "!away" -> Optional.of(new DmAction.Away());
      case "!back" -> Optional.of(new DmAction.Back());
      case "!auto" -> Optional.of(new DmAction.Auto());
      case "!status" -> Optional.of(new DmAction.Status());
      default -> Optional.of(new DmAction.Say(trimmed));
    };
  }
}
