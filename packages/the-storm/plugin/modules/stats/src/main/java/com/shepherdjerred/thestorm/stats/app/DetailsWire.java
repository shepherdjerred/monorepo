package com.shepherdjerred.thestorm.stats.app;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Wire records for detail events, matching {@code storm-stats/src/shared/ingest-details.ts}. No
 * record holds where a player is, lives or died, or who visited a place.
 */
public final class DetailsWire {
  public static final String PLAYER_RESET = "player_reset";
  public static final String TOWN_DETAILS = "town_details";
  public static final String TOWN_DAYS = "town_days";
  public static final String PLAYER_SPECIALIZATIONS = "player_specializations";
  public static final String TRACK_PROMOTIONS = "track_promotions";
  public static final String PLAYER_MINING = "player_mining";
  public static final String SHOP_LISTINGS = "shop_listings";
  public static final String SEASONAL_CALENDAR = "seasonal_calendar";
  public static final String SEASONAL_RESULT = "seasonal_result";
  public static final String TOWN_VISITS = "town_visits";
  public static final String SHARED_PLAY_OPTINS = "shared_play_optins";
  public static final String RWF_KILLS = "rwf_kills";
  public static final String ITEM_RECIPES = "item_recipes";

  /** Every detail event type, in contract order. */
  public static final List<String> TYPES =
      List.of(
          PLAYER_RESET,
          TOWN_DETAILS,
          TOWN_DAYS,
          PLAYER_SPECIALIZATIONS,
          TRACK_PROMOTIONS,
          PLAYER_MINING,
          SHOP_LISTINGS,
          SEASONAL_CALENDAR,
          SEASONAL_RESULT,
          TOWN_VISITS,
          SHARED_PLAY_OPTINS,
          RWF_KILLS,
          ITEM_RECIPES);

  public static final int MAX_TOWN_DAYS = 500;
  public static final int MAX_PLAYERS = 100;
  public static final int MAX_TRACK_PROMOTIONS = 250;
  public static final int MAX_RWF_KILLS = 250;

  private DetailsWire() {}

  public record Event(String type, String eventId, String occurredAt, @JsonUnwrapped Body body)
      implements StatsWire.ExtensionEvent {}

  /** The fields of one event type. */
  public sealed interface Body {
    @JsonIgnore
    String type();
  }

  public record PlayerReset(String playerUuid) implements Body {
    @Override
    public String type() {
      return PLAYER_RESET;
    }
  }

  /** {@code role} is owner, assistant or member. */
  public record TownMember(String playerUuid, String playerName, String role) {}

  public record TownChunk(int x, int z) {}

  public record TownLand(String world, List<TownChunk> chunks) {
    public TownLand {
      chunks = List.copyOf(chunks);
    }
  }

  /**
   * {@code kind} is town or camp. storm-stats refuses towns in historical custody. {@code
   * claimLimit} is the most chunks it may hold; null leaves it out of the JSON, for a storm-stats
   * that does not answer {@code townClaimLimits: true} and would refuse the event.
   */
  public record TownHeader(
      String townId,
      String name,
      String kind,
      @JsonInclude(JsonInclude.Include.NON_NULL) @Nullable Integer claimLimit) {}

  public record Town(
      @JsonUnwrapped TownHeader header, List<TownMember> members, List<TownLand> land) {
    public Town {
      members = List.copyOf(members);
      land = List.copyOf(land);
    }
  }

  public record Nation(String nationId, String name, String leadTownId, List<String> townIds) {
    public Nation {
      townIds = List.copyOf(townIds);
    }
  }

  /**
   * Every town, camp and nation. Replaces the last one sent. {@code joinsSince} is when the game
   * began recording joins, or null while it doesn't.
   */
  public record TownDetails(List<Town> towns, List<Nation> nations, @Nullable String joinsSince)
      implements Body {
    public TownDetails {
      towns = List.copyOf(towns);
      nations = List.copyOf(nations);
    }

    @Override
    public String type() {
      return TOWN_DETAILS;
    }
  }

  /**
   * Chunks claimed and members who joined on one Pacific day. storm-stats keeps the highest count
   * it gets, so counting only what is left today never lowers history. {@code joins} is null for
   * days before joins were recorded.
   */
  public record TownDay(String townId, String day, int claims, @Nullable Integer joins) {}

  public record TownDays(List<TownDay> days) implements Body {
    public TownDays {
      days = List.copyOf(days);
    }

    @Override
    public String type() {
      return TOWN_DAYS;
    }
  }

  /**
   * How many different people visited. Never a camp, since most are one person's home, and never a
   * town with too few visitors to stay anonymous.
   */
  public record TownVisit(String townId, int visitors) {}

  /**
   * Visitors who aren't members in one finished Pacific week, named by its Monday. {@code
   * trackedSince} is when counting began.
   */
  public record TownVisits(String weekStart, String trackedSince, List<TownVisit> towns)
      implements Body {
    public TownVisits {
      towns = List.copyOf(towns);
    }

    @Override
    public String type() {
      return TOWN_VISITS;
    }
  }

  /**
   * Everyone who turned on "Rivals and plays most with". Replaces the last one sent, so a player
   * who isn't listed has it off.
   */
  public record SharedPlayOptIns(List<String> playerUuids) implements Body {
    public SharedPlayOptIns {
      playerUuids = List.copyOf(playerUuids);
    }

    @Override
    public String type() {
      return SHARED_PLAY_OPTINS;
    }
  }

  /** {@code playerUuid} is null for a bot, since the match log doesn't say which one it was. */
  public record RwfFighter(@Nullable String playerUuid) {}

  /** {@code sequence} orders the deaths of one match. It has gaps. */
  public record RwfKillEntry(String matchId, int sequence, String at) {}

  /** {@code killer} and {@code killerKit} are null when nobody was credited. */
  public record RwfDeath(
      @Nullable RwfFighter killer, RwfFighter victim, @Nullable String killerKit, String cause) {}

  /** One death in a Search and Destroy match, never with where it happened. */
  public record RwfKill(@JsonUnwrapped RwfKillEntry entry, @JsonUnwrapped RwfDeath death) {}

  public record RwfKills(List<RwfKill> kills) implements Body {
    public RwfKills {
      kills = List.copyOf(kills);
    }

    @Override
    public String type() {
      return RWF_KILLS;
    }
  }

  public record SkillSpecialization(String skill, @Nullable String tier1, @Nullable String tier2) {}

  /** All of one player's choices. An empty list clears them. */
  public record Specializations(String playerUuid, List<SkillSpecialization> skills) {
    public Specializations {
      skills = List.copyOf(skills);
    }
  }

  public record PlayerSpecializations(List<Specializations> players) implements Body {
    public PlayerSpecializations {
      players = List.copyOf(players);
    }

    @Override
    public String type() {
      return PLAYER_SPECIALIZATIONS;
    }
  }

  /** One {@code track:<track>:<level>} ledger row. */
  public record TrackPromotion(
      long ledgerId, String playerUuid, @JsonUnwrapped TrackLevel reached) {}

  public record TrackLevel(String track, int level, long price, String at) {}

  public record TrackPromotions(List<TrackPromotion> promotions) implements Body {
    public TrackPromotions {
      promotions = List.copyOf(promotions);
    }

    @Override
    public String type() {
      return TRACK_PROMOTIONS;
    }
  }

  /**
   * Lifetime blocks mined by type, without zeros. {@code capturedAt} is when the counts were true,
   * such as the saved file's modified time. It picks the Pacific day they belong to.
   */
  public record Mining(String playerUuid, String capturedAt, Map<String, Long> mined) {
    public Mining {
      mined = Map.copyOf(mined);
    }
  }

  public record PlayerMining(List<Mining> players) implements Body {
    public PlayerMining {
      players = List.copyOf(players);
    }

    @Override
    public String type() {
      return PLAYER_MINING;
    }
  }

  /** {@code kind} is player, town or admin. */
  public record ShopOwner(String ownerKind, @Nullable String ownerUuid, String ownerName) {}

  /** {@code special} marks an enchanted, named or otherwise changed item. */
  public record ShopItem(String material, boolean special, int quantity) {}

  /** Prices for {@code quantity} items. {@code stock} is null when unknown. */
  public record ShopOffer(
      @Nullable Long buyPrice, @Nullable Long sellPrice, @Nullable Integer stock) {}

  /** One chest shop, without its location. */
  public record ShopListing(
      long shopId,
      @JsonUnwrapped ShopOwner owner,
      @JsonUnwrapped ShopItem item,
      @JsonUnwrapped ShopOffer offer) {}

  /** Every active chest shop. Replaces the last one sent. */
  public record ShopListings(List<ShopListing> listings) implements Body {
    public ShopListings {
      listings = List.copyOf(listings);
    }

    @Override
    public String type() {
      return SHOP_LISTINGS;
    }
  }

  public record SeasonalDates(String firstDay, String lastDay) {}

  /** A seasonal event with the dates of one occurrence. */
  public record SeasonalEvent(
      @JsonUnwrapped SeasonalWire.EventHeader header, @JsonUnwrapped SeasonalDates dates) {}

  public record CalendarEvent(SeasonalEvent event, List<SeasonalWire.ActivityHeader> activities) {
    public CalendarEvent {
      activities = List.copyOf(activities);
    }
  }

  /** Every yearly event with its current or next dates. Replaces the last one sent. */
  public record SeasonalCalendar(List<CalendarEvent> events) implements Body {
    public SeasonalCalendar {
      events = List.copyOf(events);
    }

    @Override
    public String type() {
      return SEASONAL_CALENDAR;
    }
  }

  /**
   * {@code milestones} are the totals (goal) or finds (hunt) that paid out. Places up to {@code
   * prizedPlaces} won a contest prize; 0 for other activities.
   */
  public record SeasonalRewards(List<Long> milestones, int prizedPlaces) {
    public SeasonalRewards {
      milestones = List.copyOf(milestones);
    }
  }

  public record SeasonalActivityResult(
      @JsonUnwrapped SeasonalWire.ActivitySnapshot activity,
      @JsonUnwrapped SeasonalRewards rewards) {}

  public record SeasonalEdition(int year, boolean complete, int participants) {}

  /** Results of the occurrence that starts in {@code year}, running or over. */
  public record SeasonalResult(
      SeasonalEvent event,
      @JsonUnwrapped SeasonalEdition edition,
      List<SeasonalActivityResult> activities)
      implements Body {
    public SeasonalResult {
      activities = List.copyOf(activities);
    }

    @Override
    public String type() {
      return SEASONAL_RESULT;
    }
  }

  /** A slot kind that takes {@code needs} of any one of {@code anyOf}. */
  public record RecipeIngredient(List<String> anyOf, int needs) {
    public RecipeIngredient {
      anyOf = List.copyOf(anyOf);
    }
  }

  /** One way to make {@code makes} of {@code item}. Items are ids such as {@code oak_log}. */
  public record ItemRecipe(
      String item, int makes, boolean smelted, List<RecipeIngredient> ingredients) {
    public ItemRecipe {
      ingredients = List.copyOf(ingredients);
    }
  }

  /** Every recipe the server has for plain items. Replaces the last set sent. */
  public record ItemRecipes(List<ItemRecipe> recipes) implements Body {
    public ItemRecipes {
      recipes = List.copyOf(recipes);
    }

    @Override
    public String type() {
      return ITEM_RECIPES;
    }
  }
}
