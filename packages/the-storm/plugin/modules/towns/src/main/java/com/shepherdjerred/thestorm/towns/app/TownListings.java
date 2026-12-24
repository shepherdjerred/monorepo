package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;

/** Builds public town summaries from the loaded, in-memory town state. Main thread only. */
public final class TownListings implements TownRead {

  private final TownsState state;

  public TownListings(TownsState state) {
    this.state = state;
  }

  @Override
  public Listing list(int limit) {
    return page(1, limit);
  }

  @Override
  public Listing page(int page, int limit) {
    if (limit < 1 || limit > 25) {
      throw new IllegalArgumentException("town list limit must be 1..25");
    }
    if (page < 1) throw new IllegalArgumentException("town list page must be positive");
    var towns = directory();
    var shown =
        towns.stream()
            .sorted(
                Comparator.comparingInt((TownSummary town) ->
                        town.name().equals("Spawn")
                            ? 0
                            : town.kind()
                                        == com.shepherdjerred.thestorm.towns.domain.heritage
                                            .HeritageSite.Kind.HERITAGE
                                    && town.name().startsWith("Historic ")
                                ? 2
                                : 1)
                    .thenComparing(TownSummary::name, String.CASE_INSENSITIVE_ORDER))
            .skip((long) (page - 1) * limit)
            .limit(limit)
            .toList();
    return new Listing(towns.size(), shown);
  }

  @Override
  public OptionalInt claims(UUID player) {
    return state
        .townOf(player)
        .filter(town -> !town.isCamp())
        .map(town -> OptionalInt.of(state.claimCount(town.id())))
        .orElseGet(OptionalInt::empty);
  }

  @Override
  public List<UUID> members(UUID townId) {
    return state.town(townId).map(town -> List.copyOf(town.members().keySet())).orElseGet(List::of);
  }

  @Override
  public Optional<MapPoint> mapPoint(String name) {
    var town = state.named(name).filter(found -> !found.isCamp());
    var claim =
        town.flatMap(found ->
            state.claimsOf(found.id()).stream()
                .map(Claim::chunk)
                .min(
                    Comparator.comparing(ChunkPos::world)
                        .thenComparingInt(ChunkPos::x)
                        .thenComparingInt(ChunkPos::z)));
    return claim
        .map(chunk -> chunkCenter(chunk.world(), chunk.x(), chunk.z()))
        .or(() ->
            state.heritage().sites().stream()
                .filter(site ->
                    site.name().equalsIgnoreCase(name)
                        || site.activeTownName().equalsIgnoreCase(name)
                        || displayName(site).equalsIgnoreCase(name))
                .findFirst()
                .map(TownListings::heritagePoint));
  }

  private static MapPoint heritagePoint(HeritageSite site) {
    if (!site.protectedAreas().isEmpty()) {
      var area = site.protectedAreas().getFirst();
      return new MapPoint(
          site.world(),
          area.from().x() + (area.to().x() - area.from().x()) / 2,
          area.from().z() + (area.to().z() - area.from().z()) / 2);
    }
    var chunk =
        site.protectedChunks().stream()
            .min(
                Comparator.comparingInt(HeritageSite.Chunk::x)
                    .thenComparingInt(HeritageSite.Chunk::z))
            .orElseThrow();
    return chunkCenter(site.world(), chunk.x(), chunk.z());
  }

  private static MapPoint chunkCenter(String world, int x, int z) {
    return new MapPoint(world, x * 16 + 8, z * 16 + 8);
  }

  @Override
  public Optional<TownSummary> info(String name) {
    var display =
        state.heritage().sites().stream()
            .filter(site -> site.activeTownName().equalsIgnoreCase(name))
            .map(this::displayName)
            .findFirst()
            .orElse(name);
    var active = state.named(name);
    if (active.isPresent()) {
      var town = active.orElseThrow();
      if (!town.isCamp()
          && state.heritage().sites().stream()
              .noneMatch(site -> site.activeTownId().equals(Optional.of(town.id())))) {
        return Optional.of(
            new TownSummary(town.name(), town.members().size(), state.claimCount(town.id())));
      }
      display =
          state.heritage().sites().stream()
              .filter(site -> site.activeTownId().equals(Optional.of(active.orElseThrow().id())))
              .map(this::displayName)
              .findFirst()
              .orElse(display);
    }
    var requested = display;
    var match =
        state.heritage().sites().stream()
            .filter(site -> site.name().equalsIgnoreCase(requested))
            .map(this::displayName)
            .findFirst()
            .orElse(requested);
    return directory().stream().filter(town -> town.name().equalsIgnoreCase(match)).findFirst();
  }

  private String displayName(com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite site) {
    return displayName(state, site);
  }

  /** A site's directory name: its own, unless its town has been renamed since import. */
  static String displayName(
      TownsState state, com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite site) {
    return site.activeTownId()
        .flatMap(state::town)
        .filter(town -> !town.name().equalsIgnoreCase(site.activeTownName()))
        .map(com.shepherdjerred.thestorm.towns.domain.town.Town::name)
        .orElseGet(site::name);
  }

  /**
   * Whether the directory entry {@code name} is a town held in historical staff custody, with no
   * mayor yet, which a returning player can ask staff to reclaim.
   */
  public boolean awaitsMayor(String name) {
    return state.heritage().sites().stream()
        .filter(site -> displayName(site).equalsIgnoreCase(name))
        .flatMap(site -> site.activeTownId().flatMap(state::town).stream())
        .anyMatch(com.shepherdjerred.thestorm.towns.domain.town.Town::historicalCustody);
  }

  /** Name completion covers the entire directory, including entries after the first page. */
  public List<String> matchingNames(String prefix) {
    var normalized = prefix.toLowerCase(Locale.ROOT);
    return directory().stream()
        .map(TownSummary::name)
        .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(normalized))
        .sorted(String.CASE_INSENSITIVE_ORDER)
        .toList();
  }

  private static String custody(
      com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite site,
      Optional<com.shepherdjerred.thestorm.towns.domain.town.Town> town) {
    var holder =
        site.editors().isEmpty()
            ? TownsCopy.townCustodyHistoric()
            : TownsCopy.townCustodyEditors(
                String.join(
                    ", ",
                    site.editors().stream()
                        .map(
                            com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite.Editor
                                ::name)
                        .toList()));
    return town.filter(com.shepherdjerred.thestorm.towns.domain.town.Town::historicalCustody)
            .isPresent()
        ? TownsCopy.townCustodyMayorUnassigned(holder)
        : holder;
  }

  private List<TownSummary> directory() {
    var result = new ArrayList<TownSummary>();
    for (var site : state.heritage().sites()) {
      var town = site.activeTownId().flatMap(state::town);
      result.add(
          new TownSummary(
              displayName(site),
              town.map(value -> value.members().size()).orElse(0),
              town.map(value -> state.claimCount(value.id())).orElse(0),
              site.kind(),
              state.heritage().footprintSize(site),
              custody(site, town),
              site.provenance()));
    }
    for (var town : state.towns()) {
      if (town.isCamp()) {
        continue;
      }
      if (state.heritage().sites().stream()
          .noneMatch(site -> site.activeTownId().equals(Optional.of(town.id())))) {
        result.add(
            new TownSummary(town.name(), town.members().size(), state.claimCount(town.id())));
      }
    }
    return List.copyOf(result);
  }
}
