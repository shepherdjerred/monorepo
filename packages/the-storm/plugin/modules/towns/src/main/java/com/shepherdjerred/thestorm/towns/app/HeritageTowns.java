package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.Optional;
import java.util.UUID;

/** {@link HeritageRead} over the loaded towns state and heritage catalog. Main thread only. */
public final class HeritageTowns implements HeritageRead {

  private final TownsState state;

  public HeritageTowns(TownsState state) {
    this.state = state;
  }

  @Override
  public PlayerTowns townsOf(UUID player) {
    var owned =
        state
            .townOf(player)
            .filter(town -> !town.isCamp() && town.mayor().equals(Optional.of(player)))
            .map(town -> new TownRef(town.id(), town.name(), displayName(town)))
            .stream()
            .toList();
    var reclaimable =
        state.heritage().sites().stream()
            .filter(
                site -> site.editors().stream().anyMatch(editor -> editor.player().equals(player)))
            .flatMap(site ->
                site
                    .activeTownId()
                    .flatMap(state::town)
                    .filter(Town::historicalCustody)
                    .map(town ->
                        new TownRef(town.id(), town.name(), TownListings.displayName(state, site)))
                    .stream())
            .toList();
    return new PlayerTowns(owned, reclaimable);
  }

  private String displayName(Town town) {
    return state.heritage().sites().stream()
        .filter(site -> site.activeTownId().equals(Optional.of(town.id())))
        .map(site -> TownListings.displayName(state, site))
        .findFirst()
        .orElseGet(town::name);
  }
}
