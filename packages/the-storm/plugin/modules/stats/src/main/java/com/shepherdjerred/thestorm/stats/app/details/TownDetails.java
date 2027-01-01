package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.ExportedTowns;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Pages;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.NationEntry;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.Roster;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.Settlement;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

/** Towns, camps and nations: members, land, and claims and joins per day. */
public final class TownDetails {
  private static final Duration PERIOD = Duration.ofMinutes(15);
  private static final ZoneId PACIFIC = ZoneId.of("America/Los_Angeles");
  // Stats covers 2026 onwards.
  private static final LocalDate FIRST_DAY = LocalDate.of(2026, 1, 1);

  private final TownAnalyticsRead towns;
  private final Supplier<CompletableFuture<Map<UUID, String>>> names;
  private final Supplier<CompletableFuture<Map<UUID, Integer>>> limits;

  /** {@code limits} are the claim limits to send, empty while storm-stats does not take them. */
  public TownDetails(
      TownAnalyticsRead towns,
      Supplier<CompletableFuture<Map<UUID, String>>> names,
      Supplier<CompletableFuture<Map<UUID, Integer>>> limits) {
    this.towns = towns;
    this.names = names;
    this.limits = limits;
  }

  public List<DetailStream<?>> streams() {
    return List.of(
        DetailStream.whole(DetailsWire.TOWN_DETAILS, PERIOD, this::readTowns),
        new DetailStream<>(
            DetailsWire.TOWN_DAYS,
            PERIOD,
            this::readDays,
            new Pages<>(DetailsWire.MAX_TOWN_DAYS, DetailsWire.TownDays::new)));
  }

  private CompletableFuture<List<Row<DetailsWire.TownDetails>>> readTowns() {
    // The limits arrive on the main thread, so the roster comes last and is put together off it.
    return limits
        .get()
        .thenCompose(most ->
            names
                .get()
                .thenCompose(known ->
                    towns
                        .roster()
                        .thenApply(
                            roster -> List.of(new Row<>("towns", details(roster, known, most))))));
  }

  private CompletableFuture<List<Row<DetailsWire.TownDay>>> readDays() {
    return towns.roster().thenApply(TownDetails::days);
  }

  /** Towns in historical custody are never sent. */
  private static List<Settlement> listed(Roster roster) {
    return roster.settlements().stream()
        .filter(town -> ExportedTowns.isCurrent(town.header().kind()))
        .toList();
  }

  private static DetailsWire.TownDetails details(
      Roster roster, Map<UUID, String> names, Map<UUID, Integer> limits) {
    var listed = listed(roster);
    var ids = listed.stream().map(town -> town.header().townId()).toList();
    return new DetailsWire.TownDetails(
        listed.stream().map(town -> town(town, names, limits.get(town.header().townId()))).toList(),
        roster.nations().stream()
            .filter(nation -> nation.townIds().stream().anyMatch(ids::contains))
            .map(nation -> nation(nation, ids))
            .toList(),
        roster.joinsSince().toString());
  }

  private static DetailsWire.Town town(
      Settlement town, Map<UUID, String> names, @Nullable Integer limit) {
    // Stats never shows unknown players, so a member without a name is left out.
    var members = new ArrayList<DetailsWire.TownMember>();
    for (var member : town.members()) {
      var name = names.get(member.player());
      if (name != null) {
        members.add(new DetailsWire.TownMember(member.player().toString(), name, member.role()));
      }
    }
    var worlds = new TreeMap<String, List<DetailsWire.TownChunk>>();
    for (var claim : town.claims()) {
      worlds
          .computeIfAbsent(claim.world(), world -> new ArrayList<>())
          .add(new DetailsWire.TownChunk(claim.x(), claim.z()));
    }
    return new DetailsWire.Town(
        new DetailsWire.TownHeader(
            town.header().townId().toString(), town.header().name(), town.header().kind(), limit),
        members,
        worlds.entrySet().stream()
            .map(world -> new DetailsWire.TownLand(world.getKey(), world.getValue()))
            .toList());
  }

  private static DetailsWire.Nation nation(NationEntry nation, List<UUID> listed) {
    // A town in custody has no mayor, so it cannot lead a nation.
    if (!listed.contains(nation.leadTownId())) {
      throw new IllegalStateException(
          "Nation " + nation.nationId() + " is led by an unlisted town");
    }
    return new DetailsWire.Nation(
        nation.nationId().toString(),
        nation.name(),
        nation.leadTownId().toString(),
        nation.townIds().stream().filter(listed::contains).map(UUID::toString).toList());
  }

  private static List<Row<DetailsWire.TownDay>> days(Roster roster) {
    var recordingBegan = day(roster.joinsSince());
    var rows = new ArrayList<Row<DetailsWire.TownDay>>();
    for (var town : listed(roster)) {
      var claims = perDay(town.claims().stream().map(claim -> claim.claimedAt()).toList());
      var joins =
          perDay(
              town.members().stream()
                  .map(member -> member.joinedAt())
                  .filter(joinedAt -> joinedAt != null)
                  .toList());
      var active = new TreeSet<>(claims.keySet());
      active.addAll(joins.keySet());
      for (var day : active) {
        var id = town.header().townId().toString();
        rows.add(
            new Row<>(
                id + "/" + day,
                new DetailsWire.TownDay(
                    id,
                    day.toString(),
                    claims.getOrDefault(day, 0),
                    day.isBefore(recordingBegan) ? null : joins.getOrDefault(day, 0))));
      }
    }
    return rows;
  }

  private static Map<LocalDate, Integer> perDay(List<Instant> times) {
    var counts = new TreeMap<LocalDate, Integer>();
    for (var time : times) {
      var day = day(time);
      if (!day.isBefore(FIRST_DAY)) {
        counts.merge(day, 1, Integer::sum);
      }
    }
    return counts;
  }

  private static LocalDate day(Instant time) {
    return LocalDate.ofInstant(time, PACIFIC);
  }
}
