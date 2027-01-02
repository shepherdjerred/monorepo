package com.shepherdjerred.thestorm.stats.app;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.util.List;
import org.jspecify.annotations.Nullable;

/** Wire records shared by the accepted-action observer and journal exporter. */
public final class InsightsWire {
  public static final int MAX_FRIEND_PAIRS = 4096;
  public static final int MAX_SHOP_TRADES = 250;

  private InsightsWire() {}

  public sealed interface Event extends StatsWire.ExtensionEvent {}

  /** Arena exposes only public matches on its journal. Stats validates the nested report. */
  public record DuelMatchCompletedEvent(
      String type, String eventId, String occurredAt, tools.jackson.databind.JsonNode match)
      implements Event {}

  public record Interaction(String playerUuid, String feature, String action) {}

  public record FeatureActionEvent(
      String type, String eventId, String occurredAt, @JsonUnwrapped Interaction interaction)
      implements Event {}

  public record FriendPair(String playerLow, String playerHigh, String since) {}

  public record TradeContext(
      String customerUuid, @Nullable String ownerUuid, String source, String direction) {}

  /**
   * {@code shopId} is left out of the JSON for a catalog trade, which has no shop, and until
   * storm-stats takes it.
   */
  public record TradeLine(
      String material,
      int quantity,
      long price,
      @JsonInclude(JsonInclude.Include.NON_NULL) @Nullable Long shopId) {}

  public record ShopTrade(
      long tradeId,
      String occurredAt,
      @JsonUnwrapped TradeContext context,
      @JsonUnwrapped TradeLine line) {}

  public record Snapshot(
      @Nullable List<FriendPair> friendships,
      @Nullable List<ShopTrade> trades,
      boolean moreTrades) {}

  public record InsightsSnapshotEvent(
      String type, String eventId, String occurredAt, @JsonUnwrapped Snapshot snapshot)
      implements Event {}
}
