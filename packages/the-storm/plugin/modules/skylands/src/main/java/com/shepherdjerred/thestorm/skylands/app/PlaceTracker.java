package com.shepherdjerred.thestorm.skylands.app;

import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Area;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Place;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Which named place each player is in, and what to tell them as that changes. Where places overlap,
 * the most important one counts, then the smaller. Leaving takes more blocks than entering, so the
 * name does not flicker at an edge, and a place a player has only just left is not named again.
 * Main thread only.
 */
public final class PlaceTracker {

  /** A player this close to a place has reached it. */
  static final int ENTER = 4;

  /** A player further away than this has left it. */
  static final int LEAVE = 12;

  /** How long after leaving a place its name stays unsaid on the way back in. */
  static final Duration COOLDOWN = Duration.ofMinutes(2);

  /** What to tell a player. */
  public sealed interface Notice {
    String name();

    /**
     * They reached a place.
     *
     * @param description what it is, or empty when the name says so
     * @param landmark true for the most important places
     */
    record Entered(String name, String description, boolean landmark) implements Notice {}

    /** They left the last place they were told about, and are in no other. */
    record Left(String name) implements Notice {}
  }

  /** Most important first. */
  private enum Rank {
    LANDMARK,
    PLACE,
    FIND,
    ROAD
  }

  /** The id of the road, which is no {@link Place}. */
  static final String ROAD = "road";

  private record Spot(String id, Rank rank, Notice.Entered notice, List<Area> areas) {

    boolean near(Corner at, int margin) {
      for (var area : areas) {
        if (area.near(at, margin)) {
          return true;
        }
      }
      return false;
    }

    long size() {
      return areas.stream().mapToLong(Spot::volume).sum();
    }

    private static long volume(Area area) {
      return (area.high().x() - area.low().x() + 1L)
          * (area.high().y() - area.low().y() + 1L)
          * (area.high().z() - area.low().z() + 1L);
    }
  }

  private static final class Visit {
    private final Map<String, Long> left = new HashMap<>();
    private @Nullable Spot spot;
    private boolean told;
  }

  /** In the order they win. */
  private final List<Spot> spots;

  private final Map<UUID, Visit> visits = new HashMap<>();

  /** Tracks players through {@code places}. */
  public PlaceTracker(SkylandsPlaces places) {
    var found = new ArrayList<Spot>();
    for (var place : places.places()) {
      found.add(spot(place));
    }
    if (!places.road().isEmpty()) {
      var notice =
          new Notice.Entered(SkylandsCopy.placeRoad(), SkylandsCopy.placeRoadAbout(), false);
      found.add(new Spot(ROAD, Rank.ROAD, notice, places.road()));
    }
    found.sort(Comparator.comparing(Spot::rank).thenComparingLong(Spot::size));
    this.spots = List.copyOf(found);
  }

  private static Spot spot(Place place) {
    var rank =
        switch (place.extent().weight()) {
          case LANDMARK -> Rank.LANDMARK;
          case PLACE -> Rank.PLACE;
          case FIND -> Rank.FIND;
        };
    var areas = place.extent().areas();
    return new Spot(
        place.id(),
        rank,
        new Notice.Entered(place.name(), place.description(), rank == Rank.LANDMARK),
        areas);
  }

  /** Notes that {@code player} is at {@code at}; returns what to tell them, if anything. */
  public Optional<Notice> observe(UUID player, Corner at, long nowMillis) {
    var visit = visits.computeIfAbsent(player, _ -> new Visit());
    var before = visit.spot;
    var now = spotAt(at);
    if (before != null
        && before.near(at, LEAVE)
        && (now == null || now.rank().compareTo(before.rank()) >= 0)) {
      return Optional.empty();
    }
    var told = visit.told;
    visit.spot = now;
    visit.told = false;
    if (before != null) {
      visit.left.put(before.id(), nowMillis);
    }
    if (now == null) {
      return before != null && told
          ? Optional.of(new Notice.Left(before.notice().name()))
          : Optional.empty();
    }
    var left = visit.left.get(now.id());
    if (left != null && nowMillis - left < COOLDOWN.toMillis()) {
      return Optional.empty();
    }
    visit.told = true;
    return Optional.of(now.notice());
  }

  /** The id of the structure {@code player} was last seen in. The road is not one. */
  public Optional<String> placeOf(UUID player) {
    var visit = visits.get(player);
    return visit == null
        ? Optional.empty()
        : Optional.ofNullable(visit.spot).map(Spot::id).filter(id -> !id.equals(ROAD));
  }

  private @Nullable Spot spotAt(Corner at) {
    for (var spot : spots) {
      if (spot.near(at, ENTER)) {
        return spot;
      }
    }
    return null;
  }

  /** Forgets {@code player}, who has left the world. */
  public void forget(UUID player) {
    visits.remove(player);
  }
}
