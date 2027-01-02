package com.shepherdjerred.thestorm.towns.domain.area;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownKind;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;

/**
 * A named place a player can walk into or out of: Spawn, a town or camp, an admin region, a
 * preserved plot, a heritage site, or the wilderness. Two positions are in the same area when their
 * {@code key}s match, so walking between two chunks of one town says nothing.
 *
 * @param kind what sort of place it is
 * @param key stable identity, such as {@code town:<uuid>} or {@code heritage:spawn}
 * @param name the configured name players see, such as {@code Spawn} or {@code Ashford}
 * @param tag a short fact worth knowing on the way in, such as {@code safe zone}
 */
public record Area(Kind kind, String key, String name, Optional<String> tag) {

  /** What sort of place an area is. */
  public enum Kind {
    SPAWN,
    TOWN,
    CAMP,
    REGION,
    ARENA,
    PARCEL,
    HERITAGE,
    WILDERNESS
  }

  /** Every unowned position is the same wilderness. */
  public static final Area WILDERNESS =
      new Area(Kind.WILDERNESS, "wilderness", TownsCopy.areaWilderness(), Optional.empty());

  static final String SAFE_ZONE = TownsCopy.areaSafeZone();

  /** The admin region that is the server spawn when no heritage site covers it. */
  static final String SPAWN_REGION = "spawn";

  public Area {
    if (key.isBlank() || name.isBlank()) {
      throw new IllegalArgumentException("an area needs a key and a name");
    }
    if (tag.isPresent() && tag.get().isBlank()) {
      throw new IllegalArgumentException("an area tag must not be blank: " + key);
    }
  }

  /**
   * The area {@code land} belongs to, or empty for a temporary work reservation, which is not a
   * place of its own: the player is still wherever they were before it.
   *
   * @param towns the town that holds a claim; every claim's town exists
   * @param spawnSites heritage site ids that are the server spawn
   */
  public static Optional<Area> of(Land land, Function<UUID, Town> towns, Set<String> spawnSites) {
    // The Spawn heritage overlay spans several separately named courts.
    if (land.underlyingLand() instanceof Land.RegionLand(var arena)
        && arena.profile() == RegionProfile.ARENA) {
      return Optional.of(
          new Area(Kind.ARENA, "region:" + arena.id(), arena.name(), Optional.empty()));
    }
    return switch (land) {
      case Land.Wilderness _ -> Optional.of(WILDERNESS);
      case Land.WorkLand _ -> Optional.empty();
      case Land.TownLand(var claim) -> Optional.of(town(towns.apply(claim.townId())));
      // Skylands names its own places as players reach them.
      case Land.RegionLand _ when land.isPlace() -> Optional.of(WILDERNESS);
      case Land.RegionLand(var region) ->
          Optional.of(
              new Area(
                  region.id().equals(SPAWN_REGION) ? Kind.SPAWN : Kind.REGION,
                  "region:" + region.id(),
                  region.name(),
                  tag(region.profile())));
      case Land.ParcelLand(var parcel) ->
          Optional.of(
              new Area(
                  Kind.PARCEL,
                  "parcel:" + parcel.definition().id(),
                  parcel.definition().name(),
                  tag(parcel.profile())));
      case Land.HeritageLand(var site, _, _) ->
          Optional.of(
              new Area(
                  spawnSites.contains(site.id()) ? Kind.SPAWN : Kind.HERITAGE,
                  "heritage:" + site.id(),
                  site.name(),
                  tag(site.profile())));
    };
  }

  private static Area town(Town town) {
    return new Area(
        town.kind() == TownKind.CAMP ? Kind.CAMP : Kind.TOWN,
        "town:" + town.id(),
        town.name(),
        Optional.empty());
  }

  private static Optional<String> tag(RegionProfile profile) {
    return profile.preventsPlayerDamage() ? Optional.of(SAFE_ZONE) : Optional.empty();
  }

  /**
   * How the area reads inside a sentence: {@code Ashford (town)}, {@code Alex's camp}, {@code
   * Spawn}.
   */
  public String label() {
    return switch (kind) {
      case TOWN -> TownsCopy.areaLabelTown(name);
      case CAMP -> TownsCopy.areaLabelCamp(name);
      case SPAWN, REGION, ARENA, PARCEL, HERITAGE, WILDERNESS -> name;
    };
  }

  /** A one- or two-word description, for a title's subtitle when there is no tag. */
  String noun() {
    return switch (kind) {
      case SPAWN -> TownsCopy.areaNounSpawn();
      case TOWN -> TownsCopy.areaNounTown();
      case CAMP -> TownsCopy.areaNounCamp();
      case REGION -> TownsCopy.areaNounRegion();
      case ARENA -> TownsCopy.areaNounArena();
      case PARCEL -> TownsCopy.areaNounParcel();
      case HERITAGE -> TownsCopy.areaNounHeritage();
      case WILDERNESS -> TownsCopy.areaNounWilderness();
    };
  }

  boolean isWilderness() {
    return kind == Kind.WILDERNESS;
  }
}
