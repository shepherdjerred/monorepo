package com.shepherdjerred.thestorm.stats.app;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/** Wire records and mapper for live seasonal event snapshots exported to {@code storm-stats}. */
public final class SeasonalWire {

  private SeasonalWire() {}

  public record Standing(String uuid, String name, long value) {}

  public record ActivityHeader(String id, String name, String kind) {}

  public record ActivityTotals(long total, long target, int participants) {}

  public record ActivitySnapshot(
      @JsonUnwrapped ActivityHeader header,
      @JsonUnwrapped ActivityTotals totals,
      List<Standing> leaders) {
    public ActivitySnapshot {
      leaders = List.copyOf(leaders);
    }
  }

  public record EventHeader(String id, String title, String theme, String currency) {}

  public record EventWindow(String firstDay, String lastDay, boolean inGracePeriod) {}

  public record ActiveEventSnapshot(
      @JsonUnwrapped EventHeader header,
      @JsonUnwrapped EventWindow window,
      List<ActivitySnapshot> activities) {
    public ActiveEventSnapshot {
      activities = List.copyOf(activities);
    }

    public boolean inGracePeriod() {
      return window.inGracePeriod();
    }
  }

  public record UpcomingEventSnapshot(String id, String title, String firstDay, String lastDay) {}

  public record Snapshot(
      String timeZone,
      List<ActiveEventSnapshot> activeEvents,
      List<UpcomingEventSnapshot> upcomingEvents) {
    public Snapshot {
      activeEvents = List.copyOf(activeEvents);
      upcomingEvents = List.copyOf(upcomingEvents);
    }
  }

  static Snapshot toSnapshot(SeasonalStatsRead.Snapshot snapshot, Map<UUID, String> names) {
    var active =
        snapshot.activeEvents().stream()
            .map(event ->
                new ActiveEventSnapshot(
                    new EventHeader(event.id(), event.title(), event.theme(), event.currency()),
                    new EventWindow(event.firstDay(), event.lastDay(), event.inGracePeriod()),
                    event.activities().stream()
                        .map(activity -> toActivity(activity, names))
                        .toList()))
            .toList();
    var upcoming =
        snapshot.upcomingEvents().stream()
            .map(event ->
                new UpcomingEventSnapshot(
                    event.id(), event.title(), event.firstDay(), event.lastDay()))
            .toList();
    return new Snapshot(snapshot.timeZone(), active, upcoming);
  }

  private static ActivitySnapshot toActivity(
      SeasonalStatsRead.ActivitySnapshot activity, Map<UUID, String> names) {
    var leaders =
        activity.leaders().stream()
            .map(standing ->
                new Standing(
                    standing.player().toString(),
                    resolveName(standing.player(), standing.name(), names),
                    Math.max(0L, standing.value())))
            .toList();
    return new ActivitySnapshot(
        new ActivityHeader(activity.id(), activity.name(), activity.kind()),
        new ActivityTotals(
            Math.max(0L, activity.total()),
            Math.max(0L, activity.target()),
            Math.max(0, activity.participants())),
        leaders);
  }

  private static String resolveName(
      UUID uuid, @Nullable String reportedName, Map<UUID, String> names) {
    var known = names.get(uuid);
    if (known != null && !known.isBlank()) {
      return CombatClassifier.boundName(known);
    }
    if (reportedName != null
        && !reportedName.isBlank()
        && !reportedName.equalsIgnoreCase(uuid.toString())) {
      return CombatClassifier.boundName(reportedName);
    }
    return PlayerNames.UNKNOWN;
  }

  static Map<UUID, String> townNamesById(List<TownAnalyticsRead.TownDirectoryEntry> towns) {
    var map = new LinkedHashMap<UUID, String>(towns.size());
    for (var town : towns) {
      map.put(town.townId(), PlayerSnapshotAssembler.boundTownName(town.name()));
    }
    return Map.copyOf(map);
  }

  static String resolvePlayerName(UUID uuid, Map<UUID, String> names) {
    var known = names.get(uuid);
    if (known != null && !known.isBlank()) {
      return CombatClassifier.boundName(known);
    }
    return PlayerNames.UNKNOWN;
  }

  static String sha256(String input) {
    try {
      var digest = MessageDigest.getInstance("SHA-256");
      return HexFormat.of().formatHex(digest.digest(input.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException("SHA-256 unavailable", e);
    }
  }
}
