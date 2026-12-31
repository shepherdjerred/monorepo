package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.GameCounterWire;
import com.shepherdjerred.thestorm.stats.app.SeasonalWire;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Verifies that detail events match the shared ingest contract. */
final class DetailContractTest {
  private static final JsonMapper JSON = JsonMapper.builder().build();

  private static final Map<String, Class<? extends Record>> BODIES =
      Map.of(
          DetailsWire.PLAYER_RESET, DetailsWire.PlayerReset.class,
          DetailsWire.TOWN_DETAILS, DetailsWire.TownDetails.class,
          DetailsWire.TOWN_DAYS, DetailsWire.TownDays.class,
          DetailsWire.PLAYER_SPECIALIZATIONS, DetailsWire.PlayerSpecializations.class,
          DetailsWire.TRACK_PROMOTIONS, DetailsWire.TrackPromotions.class,
          DetailsWire.PLAYER_MINING, DetailsWire.PlayerMining.class,
          DetailsWire.SHOP_LISTINGS, DetailsWire.ShopListings.class,
          DetailsWire.SEASONAL_CALENDAR, DetailsWire.SeasonalCalendar.class,
          DetailsWire.SEASONAL_RESULT, DetailsWire.SeasonalResult.class);

  private static final Map<String, Class<? extends Record>> ROWS =
      Map.ofEntries(
          Map.entry("townDetailFields", DetailsWire.Town.class),
          Map.entry("townMemberFields", DetailsWire.TownMember.class),
          Map.entry("townLandFields", DetailsWire.TownLand.class),
          Map.entry("townChunkFields", DetailsWire.TownChunk.class),
          Map.entry("nationFields", DetailsWire.Nation.class),
          Map.entry("townDayFields", DetailsWire.TownDay.class),
          Map.entry("playerSpecializationsFields", DetailsWire.Specializations.class),
          Map.entry("skillSpecializationFields", DetailsWire.SkillSpecialization.class),
          Map.entry("trackPromotionFields", DetailsWire.TrackPromotion.class),
          Map.entry("playerMiningFields", DetailsWire.Mining.class),
          Map.entry("shopListingFields", DetailsWire.ShopListing.class),
          Map.entry("seasonalEventFields", DetailsWire.SeasonalEvent.class),
          Map.entry("seasonalCalendarEventFields", DetailsWire.CalendarEvent.class),
          Map.entry("seasonalCalendarActivityFields", SeasonalWire.ActivityHeader.class));

  @Test
  void recordsAndLimitsMatchTheContract() throws IOException {
    var contract = IngestFixtures.readContract(JSON);
    // IngestContractTest covers the types up to and including the gameplay totals.
    var types = strings(contract.required("eventTypes"));
    assertThat(types.subList(types.indexOf(GameCounterWire.TYPE) + 1, types.size()))
        .containsExactlyElementsOf(DetailsWire.TYPES);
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
    assertThat(DetailsWire.MAX_TOWN_DAYS).isEqualTo(contract.required("maxTownDays").asInt());
    assertThat(DetailsWire.MAX_PLAYERS).isEqualTo(contract.required("maxDetailPlayers").asInt());
    assertThat(DetailsWire.MAX_TRACK_PROMOTIONS)
        .isEqualTo(contract.required("maxTrackPromotions").asInt());
  }

  private static List<String> strings(JsonNode node) {
    return node.valueStream().map(JsonNode::asString).toList();
  }
}
