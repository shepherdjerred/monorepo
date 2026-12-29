package com.shepherdjerred.thestorm.friends.app;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** The first-session introduction and the two-day sharing rule. No places or chat are retained. */
public final class Cooperation {
  public enum Signal {
    TELEPORT,
    SHARE
  }

  public record Pair(UUID actor, UUID other) {}

  private final Map<Pair, LocalDate> shares = new HashMap<>();
  private final Map<Pair, Instant> teleports = new HashMap<>();

  public void leave(UUID actor) {
    teleports.keySet().removeIf(pair -> pair.actor().equals(actor));
  }

  public boolean record(Pair pair, Instant now, Signal signal, boolean firstSession) {
    var today = now.atZone(ZoneOffset.UTC).toLocalDate();
    shares.values().removeIf(date -> date.isBefore(today.minusDays(6)));
    teleports.values().removeIf(event -> event.isBefore(now.minus(Duration.ofHours(24))));
    if (signal == Signal.TELEPORT) {
      if (firstSession) teleports.put(pair, now);
      return false;
    }
    var previous = shares.put(pair, today);
    return (firstSession && teleports.remove(pair) != null)
        || (previous != null && !previous.equals(today));
  }

  public static boolean eligible(FriendBook book, UUID actor, UUID other, Instant now) {
    if (actor.equals(other)
        || !book.settings(actor).suggestions()
        || book.areFriends(actor, other)
        || book.requested(actor, other)
        || book.requested(other, actor)) return false;
    var mine = book.suggestions(actor);
    var first = mine.get(other);
    var second = book.suggestions(other).get(actor);
    if (suppressed(first, now) || suppressed(second, now)) return false;
    var yesterday = now.minus(Duration.ofDays(1));
    return mine.values().stream().noneMatch(tip -> tip.shown().isAfter(yesterday));
  }

  private static boolean suppressed(
      @org.jspecify.annotations.Nullable Suggestion tip, Instant now) {
    return tip != null && (tip.dismissed() || tip.shown().isAfter(now.minus(Duration.ofDays(30))));
  }
}
