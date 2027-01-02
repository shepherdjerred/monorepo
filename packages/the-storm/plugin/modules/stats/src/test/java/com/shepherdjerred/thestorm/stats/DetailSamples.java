package com.shepherdjerred.thestorm.stats;

import static com.shepherdjerred.thestorm.stats.IngestSampleBatches.ALICE;
import static com.shepherdjerred.thestorm.stats.IngestSampleBatches.AT;
import static com.shepherdjerred.thestorm.stats.IngestSampleBatches.BOB;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.SeasonalWire;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.app.SurvivalWire;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** One made-up detail event of each type, with every nullable field both set and null. */
final class DetailSamples {
  private static final String TOWN = "77777777-0000-4000-8000-000000000001";
  private static final String CAMP = "77777777-0000-4000-8000-000000000002";
  private static final String NATION = "77777777-0000-4000-8000-000000000003";
  private static final String CARA = "7d2e3f4a-5b6c-4d7e-8f90-a1b2c3d4e5f6";

  private DetailSamples() {}

  static DetailsWire.Event reset() {
    return event(new DetailsWire.PlayerReset(CARA));
  }

  static DetailsWire.Event towns() {
    var land =
        new DetailsWire.TownLand(
            "frontier",
            List.of(new DetailsWire.TownChunk(12, -4), new DetailsWire.TownChunk(12, -3)));
    return event(
        new DetailsWire.TownDetails(
            List.of(
                new DetailsWire.Town(
                    new DetailsWire.TownHeader(TOWN, "Exampleton", "town", 48),
                    List.of(new DetailsWire.TownMember(ALICE, "Alice", "owner")),
                    List.of(land)),
                new DetailsWire.Town(
                    new DetailsWire.TownHeader(CAMP, "Bob's Camp", "camp", 9),
                    List.of(new DetailsWire.TownMember(BOB, "Bob", "owner")),
                    List.of())),
            List.of(new DetailsWire.Nation(NATION, "Example League", TOWN, List.of(TOWN))),
            "2026-12-08T20:15:00Z"));
  }

  static DetailsWire.Event townDays() {
    return event(
        new DetailsWire.TownDays(
            List.of(
                new DetailsWire.TownDay(TOWN, "2026-12-07", 4, null),
                new DetailsWire.TownDay(TOWN, "2026-12-09", 2, 1))));
  }

  static DetailsWire.Event specializations() {
    return event(
        new DetailsWire.PlayerSpecializations(
            List.of(
                new DetailsWire.Specializations(
                    ALICE,
                    List.of(
                        new DetailsWire.SkillSpecialization("mining", "prospector", null),
                        new DetailsWire.SkillSpecialization("axes", null, null))),
                new DetailsWire.Specializations(BOB, List.of()))));
  }

  static DetailsWire.Event promotions() {
    return event(
        new DetailsWire.TrackPromotions(
            List.of(
                new DetailsWire.TrackPromotion(
                    41L,
                    ALICE,
                    new DetailsWire.TrackLevel("mechanic", 1, 500L, "2026-12-02T18:00:00Z")),
                new DetailsWire.TrackPromotion(
                    57L,
                    ALICE,
                    new DetailsWire.TrackLevel("mechanic", 2, 1_500L, "2026-12-06T18:00:00Z")))));
  }

  static DetailsWire.Event mining() {
    return event(
        new DetailsWire.PlayerMining(
            List.of(
                new DetailsWire.Mining(
                    ALICE,
                    "2026-12-09T11:40:00Z",
                    Map.of("stone", 18_600L, "deepslate_diamond_ore", 24L)))));
  }

  static DetailsWire.Event shops() {
    return event(
        new DetailsWire.ShopListings(
            List.of(
                new DetailsWire.ShopListing(
                    7L,
                    new DetailsWire.ShopOwner("player", ALICE, "Alice"),
                    new DetailsWire.ShopItem("diamond", false, 1),
                    new DetailsWire.ShopOffer(55L, 45L, 64)),
                new DetailsWire.ShopListing(
                    9L,
                    new DetailsWire.ShopOwner("admin", null, "Server"),
                    new DetailsWire.ShopItem("iron_pickaxe", true, 1),
                    new DetailsWire.ShopOffer(null, 20L, null)))));
  }

  static DetailsWire.Event calendar() {
    return event(
        new DetailsWire.SeasonalCalendar(
            List.of(
                new DetailsWire.CalendarEvent(
                    winterVigil(),
                    List.of(new SeasonalWire.ActivityHeader("doors", "Vigil Doors", "doors"))))));
  }

  static DetailsWire.Event result() {
    return event(
        new DetailsWire.SeasonalResult(
            winterVigil(),
            new DetailsWire.SeasonalEdition(2026, false, 2),
            List.of(
                new DetailsWire.SeasonalActivityResult(
                    new SeasonalWire.ActivitySnapshot(
                        new SeasonalWire.ActivityHeader("lights", "Light the Vigil", "goal"),
                        new SeasonalWire.ActivityTotals(140L, 240L, 2),
                        List.of(
                            new SeasonalWire.Standing(ALICE, "Alice", 90L),
                            new SeasonalWire.Standing(BOB, "Bob", 50L))),
                    new DetailsWire.SeasonalRewards(List.of(100L, 240L), 0)),
                new DetailsWire.SeasonalActivityResult(
                    new SeasonalWire.ActivitySnapshot(
                        new SeasonalWire.ActivityHeader("derby", "Ice Derby", "contest"),
                        new SeasonalWire.ActivityTotals(12L, 0L, 1),
                        List.of(new SeasonalWire.Standing(BOB, "Bob", 12L))),
                    new DetailsWire.SeasonalRewards(List.of(), 5)))));
  }

  /** The week of Monday, November 30, which was over when the sample was sent. */
  static DetailsWire.Event townVisits() {
    return event(
        new DetailsWire.TownVisits(
            "2026-11-30", "2026-12-02T18:00:00Z", List.of(new DetailsWire.TownVisit(TOWN, 17L))));
  }

  static DetailsWire.Event sharedPlayOptIns() {
    return event(new DetailsWire.SharedPlayOptIns(List.of(ALICE)));
  }

  /** A kill, a bot's kill, and a fall nobody caused, in one match. */
  static DetailsWire.Event itemRecipes() {
    return event(
        new DetailsWire.ItemRecipes(
            List.of(
                new DetailsWire.ItemRecipe(
                    "torch",
                    4,
                    false,
                    List.of(
                        new DetailsWire.RecipeIngredient(List.of("coal", "charcoal"), 1),
                        new DetailsWire.RecipeIngredient(List.of("stick"), 1))),
                new DetailsWire.ItemRecipe(
                    "glass",
                    1,
                    true,
                    List.of(new DetailsWire.RecipeIngredient(List.of("sand", "red_sand"), 1))))));
  }

  static DetailsWire.Event rwfKills() {
    var alice = new DetailsWire.RwfFighter(ALICE);
    var bot = new DetailsWire.RwfFighter(null);
    return event(
        new DetailsWire.RwfKills(
            List.of(
                kill(
                    1,
                    "2026-12-09T11:41:00Z",
                    new DetailsWire.RwfDeath(alice, bot, "longbow", "Shot")),
                kill(
                    4,
                    "2026-12-09T11:42:00Z",
                    new DetailsWire.RwfDeath(
                        bot, new DetailsWire.RwfFighter(BOB), "trooper", "Melee")),
                kill(
                    5,
                    "2026-12-09T11:43:00Z",
                    new DetailsWire.RwfDeath(null, alice, null, "Fall")))));
  }

  private static DetailsWire.RwfKill kill(int sequence, String at, DetailsWire.RwfDeath death) {
    return new DetailsWire.RwfKill(
        new DetailsWire.RwfKillEntry("55555555-5555-4666-8777-000000000001", sequence, at), death);
  }

  /** A run two people fell in. Alice spent more than she earned, from the shared bank. */
  static StatsWire.ArenaRunCompletedEvent survivalRun() {
    return new StatsWire.ArenaRunCompletedEvent(
        "arena_run_completed",
        "44444444-5555-4666-8777-888888888888",
        AT,
        "44444444-5555-4666-8777-999999999999",
        "settlement",
        "survival",
        "2026-12-09T11:20:00Z",
        AT,
        11,
        false,
        0,
        List.of(
            new StatsWire.ArenaRunPlayer(
                ALICE,
                "Alice",
                "MEDIC",
                92,
                2,
                0L,
                0,
                640L,
                48L,
                new SurvivalWire.Player(
                    11,
                    new SurvivalWire.Purchases(
                        Map.of("districts", 40L, "boxes", 16L),
                        1,
                        1,
                        new SurvivalWire.Upgrades(0, 0, 0, 2)),
                    Map.of("zombie", 1, "unknown", 1))),
            new StatsWire.ArenaRunPlayer(
                BOB,
                "Bob",
                null,
                0,
                0,
                0L,
                0,
                0L,
                0L,
                new SurvivalWire.Player(
                    3,
                    new SurvivalWire.Purchases(
                        Map.of(), 0, 0, new SurvivalWire.Upgrades(0, 0, 0, 0)),
                    Map.of()))),
        new SurvivalWire.Run("fallen", List.of("market")));
  }

  private static DetailsWire.SeasonalEvent winterVigil() {
    return new DetailsWire.SeasonalEvent(
        new SeasonalWire.EventHeader("winter_vigil", "Winter Vigil", "winter", "Vigil Embers"),
        new DetailsWire.SeasonalDates("2026-12-01", "2026-12-31"));
  }

  private static DetailsWire.Event event(DetailsWire.Body body) {
    var id = UUID.nameUUIDFromBytes(body.type().getBytes(StandardCharsets.UTF_8)).toString();
    return new DetailsWire.Event(body.type(), id, AT, body);
  }
}
