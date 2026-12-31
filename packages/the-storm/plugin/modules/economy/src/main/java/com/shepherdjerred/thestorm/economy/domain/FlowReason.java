package com.shepherdjerred.thestorm.economy.domain;

import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * What a payment to or from the server was for. Ledger reasons carry ids and names ({@code
 * shop:12:buy}, {@code eco-give by Alice}), so there is no limit to how many there are. Totals for
 * storm-stats use these labels instead. storm-stats refuses more than 500 totals, and 30 days of
 * every label is 450, so a new label also needs a higher limit there.
 */
public enum FlowReason {
  STARTING_BALANCE("starting-balance", "starting-balance$"),
  SKILLS("skill milestone:", "skill milestone:"),
  STAFF("admin", "(?:eco-(?:give|take|set)|grant|admin)\\b"),
  QUESTS("quest:", "quests?:"),
  SEASONAL("seasonal event", "seasonal "),
  SHOPS("shop:", "(?:refund:)?(?:shops?|chest|catalog):"),
  ARENA("arena:", "arena:"),
  SEARCH_AND_DESTROY("snd:", "(?:rwf|snd):"),
  TRACKS("track:", "tracks?(?:-refund)?:"),
  TELEPORTS("teleport:", "teleport:|rtp refund$"),
  PLOT_RENT("plot:", "plot:"),
  TOWNS("town:", "town:"),
  LOCKS("lock:", "lock:"),
  REBALANCE("economy:crystal-rebalance", "economy:crystal-rebalance$"),
  OTHER("other", "");

  private final String label;
  private final Pattern start;

  FlowReason(String label, String start) {
    this.label = label;
    this.start = Pattern.compile(start);
  }

  public String label() {
    return label;
  }

  public static List<String> labels() {
    return Arrays.stream(values()).map(FlowReason::label).toList();
  }

  /** The first whose pattern starts the ledger's {@code reason}; anything unknown is OTHER. */
  public static FlowReason of(String reason) {
    var text = reason.toLowerCase(Locale.ROOT);
    return Arrays.stream(values())
        .filter(candidate -> candidate.start.matcher(text).lookingAt())
        .findFirst()
        .orElse(OTHER);
  }
}
