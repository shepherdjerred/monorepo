package com.shepherdjerred.thestorm.stats;

import static com.shepherdjerred.thestorm.stats.IngestSampleBatches.ALICE;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.GameCounterWire;
import com.shepherdjerred.thestorm.stats.app.GateWire;
import com.shepherdjerred.thestorm.stats.app.SeasonalWire;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.app.SurvivalWire;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Verifies that detail events match the shared ingest contract. */
final class DetailContractTest {
  private static final JsonMapper JSON = JsonMapper.builder().build();

  private static final Map<String, Class<? extends Record>> BODIES =
      Map.ofEntries(
          Map.entry(DetailsWire.PLAYER_RESET, DetailsWire.PlayerReset.class),
          Map.entry(DetailsWire.TOWN_DETAILS, DetailsWire.TownDetails.class),
          Map.entry(DetailsWire.TOWN_DAYS, DetailsWire.TownDays.class),
          Map.entry(DetailsWire.PLAYER_SPECIALIZATIONS, DetailsWire.PlayerSpecializations.class),
          Map.entry(DetailsWire.TRACK_PROMOTIONS, DetailsWire.TrackPromotions.class),
          Map.entry(DetailsWire.PLAYER_MINING, DetailsWire.PlayerMining.class),
          Map.entry(DetailsWire.SHOP_LISTINGS, DetailsWire.ShopListings.class),
          Map.entry(DetailsWire.SEASONAL_CALENDAR, DetailsWire.SeasonalCalendar.class),
          Map.entry(DetailsWire.SEASONAL_RESULT, DetailsWire.SeasonalResult.class),
          Map.entry(DetailsWire.TOWN_VISITS, DetailsWire.TownVisits.class),
          Map.entry(DetailsWire.SHARED_PLAY_OPTINS, DetailsWire.SharedPlayOptIns.class),
          Map.entry(DetailsWire.RWF_KILLS, DetailsWire.RwfKills.class),
          Map.entry(DetailsWire.ITEM_RECIPES, DetailsWire.ItemRecipes.class));

  private static final Map<String, Class<? extends Record>> ROWS =
      Map.ofEntries(
          Map.entry("townDetailFields", DetailsWire.Town.class),
          Map.entry("townMemberFields", DetailsWire.TownMember.class),
          Map.entry("townLandFields", DetailsWire.TownLand.class),
          Map.entry("townChunkFields", DetailsWire.TownChunk.class),
          Map.entry("nationFields", DetailsWire.Nation.class),
          Map.entry("townDayFields", DetailsWire.TownDay.class),
          Map.entry("townVisitFields", DetailsWire.TownVisit.class),
          Map.entry("stargateNetworkFields", GateWire.Network.class),
          Map.entry("gateOwnerFields", GateWire.Owner.class),
          Map.entry("survivalRunFields", SurvivalWire.Run.class),
          Map.entry("survivalRunPlayerFields", SurvivalWire.Player.class),
          Map.entry("survivalUpgradeFields", SurvivalWire.Upgrades.class),
          Map.entry("rwfKillFields", DetailsWire.RwfKill.class),
          Map.entry("itemRecipeFields", DetailsWire.ItemRecipe.class),
          Map.entry("recipeIngredientFields", DetailsWire.RecipeIngredient.class),
          Map.entry("rwfFighterFields", DetailsWire.RwfFighter.class),
          Map.entry("playerSpecializationsFields", DetailsWire.Specializations.class),
          Map.entry("skillSpecializationFields", DetailsWire.SkillSpecialization.class),
          Map.entry("trackPromotionFields", DetailsWire.TrackPromotion.class),
          Map.entry("playerMiningFields", DetailsWire.Mining.class),
          Map.entry("shopListingFields", DetailsWire.ShopListing.class),
          Map.entry("seasonalEventFields", DetailsWire.SeasonalEvent.class),
          Map.entry("seasonalActivityResultFields", DetailsWire.SeasonalActivityResult.class),
          Map.entry("seasonalCalendarEventFields", DetailsWire.CalendarEvent.class),
          Map.entry("seasonalCalendarActivityFields", SeasonalWire.ActivityHeader.class));

  @Test
  void recordsAndLimitsMatchTheContract() throws IOException {
    var contract = IngestFixtures.readContract(JSON);
    assertThat(GateWire.MAX_OWNERS).isEqualTo(contract.required("maxGateOwners").asInt());
    // IngestContractTest covers the types up to and including the gameplay totals.
    var types = strings(contract.required("eventTypes"));
    // ArenaRunExportTest checks the duel envelope separately from the detail records.
    var afterTotals = new ArrayList<>(DetailsWire.TYPES);
    afterTotals.add("duel_match_completed");
    assertThat(types.subList(types.indexOf(GameCounterWire.TYPE) + 1, types.size()))
        .containsExactlyElementsOf(afterTotals);
    assertThat(BODIES.keySet()).containsExactlyInAnyOrderElementsOf(DetailsWire.TYPES);
    BODIES.forEach((type, body) -> {
      var fields = new ArrayList<>(List.of("type", "eventId", "occurredAt"));
      fields.addAll(IngestFixtures.wireFields(body));
      assertThat(fields)
          .as(type)
          .containsExactlyElementsOf(strings(contract.required("eventFields").required(type)));
    });
    ROWS.forEach((name, row) ->
        assertThat(IngestFixtures.wireFields(row))
            .as(name)
            .containsExactlyElementsOf(strings(contract.required(name))));
    assertThat(SurvivalWire.EMERALD_USES)
        .containsExactlyElementsOf(strings(contract.required("survivalEmeraldUses")));
    assertThat(SurvivalWire.ENDINGS)
        .containsExactlyElementsOf(strings(contract.required("survivalEndings")));
    assertThat(DetailsWire.MAX_TOWN_DAYS).isEqualTo(contract.required("maxTownDays").asInt());
    assertThat(DetailsWire.MAX_PLAYERS).isEqualTo(contract.required("maxDetailPlayers").asInt());
    assertThat(DetailsWire.MAX_TRACK_PROMOTIONS)
        .isEqualTo(contract.required("maxTrackPromotions").asInt());
    assertThat(DetailsWire.MAX_RWF_KILLS).isEqualTo(contract.required("maxRwfKills").asInt());
  }

  /** An older storm-stats refuses an unknown key, even a null one. */
  @Test
  void aRunWithoutSurvivalDetailsLeavesThemOut() {
    var run =
        Objects.requireNonNull(IngestSampleBatches.all().get("populated")).events().getFirst();
    var player = new StatsWire.ArenaRunPlayer(ALICE, "Alice", null, 0, 0, 0L, 0, 0L, null, null);
    assertThat(JSON.valueToTree(run).propertyNames())
        .contains("players")
        .doesNotContain("survival");
    assertThat(JSON.valueToTree(player).propertyNames())
        .contains("survivalXp")
        .doesNotContain("emeraldsEarned", "survival");
  }

  private static List<String> strings(JsonNode node) {
    return node.valueStream().map(JsonNode::asString).toList();
  }
}
