package com.shepherdjerred.thestorm.stats.app.details;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.ClaimedChunk;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.NationEntry;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.Resident;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.Roster;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.Settlement;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.SettlementHeader;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

final class TownDetailsTest {

  private static final UUID ALICE = new UUID(0x4000L, 1);
  private static final UUID BOB = new UUID(0x4000L, 2);
  private static final UUID NAMELESS = new UUID(0x4000L, 3);
  private static final UUID TOWN = new UUID(1, 1);
  private static final UUID CAMP = new UUID(1, 2);
  private static final UUID OLD = new UUID(1, 3);
  private static final Map<UUID, String> NAMES = Map.of(ALICE, "Alice", BOB, "Bob");
  // Pacific is UTC-8 in December and January.
  private static final Instant RECORDING = Instant.parse("2026-12-10T20:00:00Z");

  private static ClaimedChunk chunk(String world, int x, String at) {
    return new ClaimedChunk(world, x, 0, Instant.parse(at));
  }

  private static Resident resident(UUID player, String role, @Nullable String joinedAt) {
    return new Resident(player, role, joinedAt == null ? null : Instant.parse(joinedAt));
  }

  private static NationEntry nation(long id, String name, UUID lead, UUID... towns) {
    return new NationEntry(new UUID(2, id), name, lead, List.of(towns));
  }

  private static TownDetails details(List<Settlement> settlements, List<NationEntry> nations) {
    var towns = mock(TownAnalyticsRead.class);
    when(towns.roster())
        .thenReturn(CompletableFuture.completedFuture(new Roster(settlements, nations, RECORDING)));
    return new TownDetails(
        towns,
        () -> CompletableFuture.completedFuture(NAMES),
        () -> CompletableFuture.completedFuture(Map.of(TOWN, 48)));
  }

  private static List<Object> read(TownDetails details, int stream) {
    return details.streams().get(stream).read().get().join().stream()
        .<Object>map(DetailStream.Row::value)
        .toList();
  }

  @Test
  void sendsTownsAndCampsWithoutTownsInCustodyOrMembersWithoutNames() {
    var town =
        new Settlement(
            new SettlementHeader(TOWN, "Exampleton", "town"),
            List.of(resident(ALICE, "owner", null), resident(NAMELESS, "assistant", null)),
            List.of(
                chunk("frontier", 1, "2025-03-01T00:00:00Z"),
                chunk("frontier", 2, "2026-06-01T00:00:00Z"),
                chunk("world", 3, "2026-06-01T00:00:00Z")));
    var camp =
        new Settlement(
            new SettlementHeader(CAMP, "Bob's Camp", "camp"),
            List.of(resident(BOB, "owner", null)),
            List.of());
    var old =
        new Settlement(
            new SettlementHeader(OLD, "Old Keep", "heritage"),
            List.of(),
            List.of(chunk("world", 9, "2026-06-01T00:00:00Z")));

    var sent =
        read(
            details(
                List.of(town, camp, old),
                List.of(
                    nation(1, "ExampleLeague", TOWN, TOWN, OLD), nation(2, "OldLeague", OLD, OLD))),
            0);

    assertThat(sent)
        .containsExactly(
            new DetailsWire.TownDetails(
                List.of(
                    new DetailsWire.Town(
                        new DetailsWire.TownHeader(TOWN.toString(), "Exampleton", "town", 48),
                        List.of(new DetailsWire.TownMember(ALICE.toString(), "Alice", "owner")),
                        List.of(
                            new DetailsWire.TownLand(
                                "frontier",
                                List.of(
                                    new DetailsWire.TownChunk(1, 0),
                                    new DetailsWire.TownChunk(2, 0))),
                            new DetailsWire.TownLand(
                                "world", List.of(new DetailsWire.TownChunk(3, 0))))),
                    new DetailsWire.Town(
                        new DetailsWire.TownHeader(CAMP.toString(), "Bob's Camp", "camp", null),
                        List.of(new DetailsWire.TownMember(BOB.toString(), "Bob", "owner")),
                        List.of())),
                List.of(
                    new DetailsWire.Nation(
                        new UUID(2, 1).toString(),
                        "ExampleLeague",
                        TOWN.toString(),
                        List.of(TOWN.toString()))),
                "2026-12-10T20:00:00Z"));
  }

  @Test
  void countsClaimsFrom2026AndJoinsFromRecordingOnPacificDays() {
    var town =
        new Settlement(
            new SettlementHeader(TOWN, "Exampleton", "town"),
            List.of(
                resident(ALICE, "owner", null),
                // The day recording began, and the last second of the next Pacific day.
                resident(BOB, "member", "2026-12-10T21:00:00Z"),
                resident(NAMELESS, "member", "2026-12-12T07:59:59Z")),
            List.of(
                // Either side of 2026 in Pacific time.
                chunk("world", 1, "2026-01-01T07:59:59Z"),
                chunk("world", 2, "2026-01-01T08:00:00Z"),
                // Either side of Pacific midnight, before recording.
                chunk("world", 3, "2026-12-09T07:59:59Z"),
                chunk("world", 4, "2026-12-09T08:00:00Z"),
                chunk("world", 5, "2026-12-13T12:00:00Z")));
    var id = TOWN.toString();

    assertThat(read(details(List.of(town), List.of()), 1))
        .containsExactly(
            new DetailsWire.TownDay(id, "2026-01-01", 1, null),
            new DetailsWire.TownDay(id, "2026-12-08", 1, null),
            new DetailsWire.TownDay(id, "2026-12-09", 1, null),
            new DetailsWire.TownDay(id, "2026-12-10", 0, 1),
            new DetailsWire.TownDay(id, "2026-12-11", 0, 1),
            new DetailsWire.TownDay(id, "2026-12-13", 1, 0));
  }
}
