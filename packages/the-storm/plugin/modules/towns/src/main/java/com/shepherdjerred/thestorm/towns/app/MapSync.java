package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.map.ClaimOutlines;
import com.shepherdjerred.thestorm.towns.domain.map.Outline;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelDefinition;
import com.shepherdjerred.thestorm.towns.domain.region.Cuboid;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;

/**
 * Keeps a {@link TownMap} showing every town's land: redraws a town when its claims or name change,
 * erases it when it is deleted, and redraws everything after a reload or when the map starts. Main
 * thread only.
 */
public final class MapSync implements TownEvents {

  private final TownsState state;
  private final TownMap map;
  private final Function<UUID, String> names;

  /** Heritage sites last drawn as old towns. */
  private final Set<String> oldTownSites = new HashSet<>();

  public MapSync(TownsState state, TownMap map) {
    this(state, map, id -> TownsCopy.commonUnknownPlayer());
  }

  public MapSync(TownsState state, TownMap map, Function<UUID, String> names) {
    this.state = state;
    this.map = map;
    this.names = names;
  }

  @Override
  public void landChanged(UUID townId) {
    drawLand(townId);
    siteChanged(townId);
  }

  private void drawLand(UUID townId) {
    var town = state.town(townId);
    if (town.isEmpty()) {
      map.erase(townId);
      return;
    }
    var chunks = state.claimsOf(townId).stream().map(Claim::chunk).toList();
    if (chunks.isEmpty()) {
      map.erase(townId);
      return;
    }
    if (town.get().isCamp()) {
      var personal =
          state.claimsOf(townId).stream()
              .filter(claim -> claim.resident().isPresent())
              .map(claim ->
                  new TownMap.Labelled(
                      personalId(townId, claim.chunk()),
                      names.apply(claim.resident().orElseThrow()),
                      ClaimOutlines.of(List.of(claim.chunk()))))
              .toList();
      map.drawCamp(
          townId,
          TownsCopy.mapCampLabel(names.apply(town.get().owner())),
          ClaimOutlines.of(chunks),
          personal);
      return;
    }
    if (town.get().historicalCustody()) {
      // Staff hold it for a returning mayor, so it has no mayor or residents to show.
      map.drawOld(TownMap.Old.TOWN, townId, town.get().name(), ClaimOutlines.of(chunks));
      return;
    }
    var owner = town.get().owner();
    var mayor = new TownMap.Resident(owner, names.apply(owner));
    var residents =
        town.get().members().keySet().stream()
            .filter(id -> !id.equals(owner))
            .map(id -> new TownMap.Resident(id, names.apply(id)))
            .sorted(
                Comparator.comparing(TownMap.Resident::name, String.CASE_INSENSITIVE_ORDER)
                    .thenComparing(TownMap.Resident::id))
            .toList();
    map.drawTown(
        townId,
        town.get().name(),
        ClaimOutlines.of(chunks),
        new TownMap.Residents(mayor, residents));
  }

  @Override
  public void removed(UUID townId) {
    map.erase(townId);
    siteChanged(townId);
  }

  @Override
  public void reloaded() {
    redrawAll();
  }

  /** Clears the map and draws every town again. */
  public void redrawAll() {
    map.eraseAll();
    state.towns().forEach(town -> drawLand(town.id()));
    oldTownSites.clear();
    state.heritage().sites().forEach(this::drawSite);
    state.parcels().ifPresent(book -> book.definitions().forEach(this::drawHolding));
  }

  /** A heritage site is an old town while staff hold its town, and a heritage site otherwise. */
  private void drawSite(HeritageSite site) {
    var oldTown = inCustody(site);
    if (oldTown) {
      oldTownSites.add(site.id());
    } else {
      oldTownSites.remove(site.id());
    }
    map.drawOld(
        oldTown ? TownMap.Old.TOWN : TownMap.Old.HERITAGE,
        mapId("heritage:" + site.id()),
        TownsCopy.mapHeritageLabel(site.name(), site.kind()),
        heritageOutlines(site));
  }

  /** Moves a town's heritage site when staff gave the town a mayor, or the town is gone. */
  private void siteChanged(UUID townId) {
    state
        .heritage()
        .ofTown(townId)
        .filter(site -> oldTownSites.contains(site.id()) != inCustody(site))
        .ifPresent(this::drawSite);
  }

  private boolean inCustody(HeritageSite site) {
    return site.activeTownId().flatMap(state::town).filter(Town::historicalCustody).isPresent();
  }

  private void drawHolding(ParcelDefinition holding) {
    var id = mapId("holding:" + holding.id());
    var name = TownsCopy.mapHoldingLabel(holding.name(), holding.kind());
    var outlines = Map.of(holding.area().world(), List.of(outline(holding.area())));
    if (holding.kind().fromOlderMap()) {
      map.drawOld(TownMap.Old.HERITAGE, id, name, outlines);
    } else {
      map.draw(id, name, outlines);
    }
  }

  private static UUID mapId(String key) {
    return UUID.nameUUIDFromBytes(key.getBytes(java.nio.charset.StandardCharsets.UTF_8));
  }

  private static Map<String, List<Outline>> heritageOutlines(HeritageSite site) {
    var chunks =
        site.protectedChunks().stream()
            .map(chunk -> new ChunkPos(site.world(), chunk.x(), chunk.z()))
            .toList();
    var outlines = new ArrayList<>(ClaimOutlines.of(chunks).getOrDefault(site.world(), List.of()));
    site.protectedAreas().forEach(area -> outlines.add(outline(area)));
    return Map.of(site.world(), List.copyOf(outlines));
  }

  private static UUID personalId(UUID townId, ChunkPos chunk) {
    var key = "personal:" + townId + ":" + chunk.world() + ":" + chunk.x() + ":" + chunk.z();
    return mapId(key);
  }

  private static Outline outline(Cuboid area) {
    return new Outline(
        List.of(
            new Outline.Corner(area.from().x(), area.from().z()),
            new Outline.Corner(area.to().x() + 1, area.from().z()),
            new Outline.Corner(area.to().x() + 1, area.to().z() + 1),
            new Outline.Corner(area.from().x(), area.to().z() + 1)),
        List.of());
  }
}
