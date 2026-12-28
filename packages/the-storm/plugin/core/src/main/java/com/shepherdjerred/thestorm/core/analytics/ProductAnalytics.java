package com.shepherdjerred.thestorm.core.analytics;

import java.util.Map;
import java.util.UUID;
import java.util.function.BiConsumer;

/** Typed, non-blocking product instrumentation. Calls may arrive from asynchronous chat. */
public interface ProductAnalytics {
  enum Mode {
    SURVIVAL,
    ARENA,
    SEARCH_AND_DESTROY
  }

  enum Action {
    GUIDE_OPENED("onboarding", "guide_opened"),
    HOME_SET("survival", "home_set"),
    HOME_USED("survival", "home_used"),
    WARP_USED("survival", "warp_used"),
    RANDOM_TELEPORT("survival", "random_teleport"),
    BALANCE_VIEWED("economy", "balance_viewed"),
    MONEY_TRANSFERRED("economy", "money_transferred"),
    SHOP_OPENED("shops", "opened"),
    SHOP_BOUGHT("shops", "bought"),
    SHOP_SOLD("shops", "sold"),
    TOWN_VIEWED("towns", "viewed"),
    TOWN_CREATED("towns", "created"),
    TOWN_JOINED("towns", "joined"),
    LAND_CLAIMED("towns", "land_claimed"),
    QUEST_JOURNAL_OPENED("quests", "journal_opened"),
    QUEST_STARTED("quests", "started"),
    QUEST_COMPLETED("quests", "completed"),
    SPELL_CAST("spells", "cast"),
    ARENA_JOINED("arena", "joined"),
    ARENA_STARTED("arena", "match_started"),
    ARENA_COMPLETED("arena", "match_completed"),
    ARENA_LEFT("arena", "left"),
    RWF_JOINED("search_and_destroy", "joined"),
    RWF_STARTED("search_and_destroy", "match_started"),
    RWF_COMPLETED("search_and_destroy", "match_completed"),
    RWF_LEFT("search_and_destroy", "left"),
    SEASONAL_OVERVIEW_OPENED("seasonal", "overview_opened"),
    SEASONAL_DOORS_OPENED("seasonal", "doors_opened"),
    SEASONAL_TOP_OPENED("seasonal", "top_opened"),
    VOICE_CONNECTED("voice", "connected"),
    VOICE_SPOKE("voice", "spoke"),
    VOICE_GROUP_CREATED("voice", "group_created"),
    VOICE_GROUP_JOINED("voice", "group_joined");

    private final String feature;
    private final String action;

    Action(String feature, String action) {
      this.feature = feature;
      this.action = action;
    }

    public String feature() {
      return feature;
    }

    public String action() {
      return action;
    }
  }

  /** One authoritative accepted interaction, never a command attempt or automatic reward. */
  void interaction(UUID player, Action action);

  /**
   * Observe accepted actions without forwarding any product analytics identifiers or properties.
   * The callback must be thread-safe and non-blocking. Run the returned handle to unsubscribe.
   */
  default Runnable observeInteractions(BiConsumer<UUID, Action> observer) {
    return () -> {};
  }

  /**
   * A named game event a player caused, sent under its own analytics event name. Properties are
   * bounded game facts (ids, counts, outcomes); never names, chat or anything typed.
   */
  enum GameEvent {
    /** A human's Search and Destroy match ended, with their result and score. */
    RWF_MATCH_COMPLETED("rwf_match_completed"),
    /** A human picked a kit. */
    RWF_KIT_SELECTED("rwf_kit_selected"),
    /** A human voted for a map. */
    RWF_MAP_VOTE("rwf_map_vote"),
    /** A human used a killstreak reward. */
    RWF_KILLSTREAK_USED("rwf_killstreak_used"),
    /** A human bought a kit. */
    RWF_KIT_PURCHASED("rwf_kit_purchased"),
    /** A human was shown the arrival welcome or opened the picker from their compass. */
    ARRIVAL_DIALOG_SHOWN("arrival_dialog_shown"),
    /** A random teleport landed a player in wilderness. */
    RTP_COMPLETED("rtp_completed"),
    /** A random teleport search failed before landing. */
    RTP_FAILED("rtp_failed"),
    /** A human changed worlds, with the world buckets, cause, declared route and any anomaly. */
    WORLD_CHANGED("world_changed"),
    /** A human opened an Advent / seasonal calendar door. */
    SEASONAL_DOOR_OPENED("seasonal_door_opened"),
    /** A human found a hidden seasonal hunt item (such as a Lost Present). */
    SEASONAL_HUNT_FOUND("seasonal_hunt_found"),
    /** A human contributed to a seasonal community goal. */
    SEASONAL_GOAL_CONTRIBUTED("seasonal_goal_contributed"),
    /** A human bought an item or special offer from a seasonal shop. */
    SEASONAL_SHOP_PURCHASED("seasonal_shop_purchased"),
    /** A human activated an interactive seasonal keepsake item. */
    SEASONAL_ITEM_USED("seasonal_item_used"),
    /** Unspent seasonal currency expired after an event's post-event grace window ended. */
    SEASONAL_CURRENCY_EXPIRED("seasonal_currency_expired"),
    /** A human completed the Simple Voice Chat UDP handshake. */
    STORM_VOICE_CONNECTED("storm_voice_connected"),
    /** A human's Simple Voice Chat session ended, with connected and speaking totals. */
    STORM_VOICE_SESSION_ENDED("storm_voice_session_ended"),
    /** A human created a Simple Voice Chat group. */
    STORM_VOICE_GROUP_CREATED("storm_voice_group_created"),
    /** A human joined a Simple Voice Chat group. */
    STORM_VOICE_GROUP_JOINED("storm_voice_group_joined");

    private final String eventName;

    GameEvent(String eventName) {
      this.eventName = eventName;
    }

    public String eventName() {
      return eventName;
    }
  }

  /**
   * {@code player} caused {@code event}. Values are strings, numbers or booleans; anything else is
   * a programming error and throws.
   */
  void game(UUID player, GameEvent event, Map<String, Object> properties);

  /** Throws unless every value of {@code properties} is a string, number or boolean. */
  static Map<String, Object> checked(Map<String, Object> properties) {
    for (var entry : properties.entrySet()) {
      var value = entry.getValue();
      if (!(value instanceof String || value instanceof Number || value instanceof Boolean)) {
        throw new IllegalArgumentException(
            "analytics property " + entry.getKey() + " must be a string, number or boolean");
      }
    }
    return Map.copyOf(properties);
  }

  /** The accepted membership transition, including lobby and spectator membership. */
  void mode(UUID player, Mode mode);

  /** An actual transition in Essentials' AFK state. */
  void afk(UUID player, boolean away);

  /** Explicitly disabled collection for isolated module tests and previews. */
  static ProductAnalytics disabled() {
    return DisabledAnalytics.INSTANCE;
  }
}
