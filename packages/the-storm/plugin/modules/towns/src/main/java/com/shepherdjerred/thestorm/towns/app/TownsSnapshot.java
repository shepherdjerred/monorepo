package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import java.util.List;

/**
 * Everything stored, as loaded at enable.
 *
 * @param towns every town with its members
 * @param claims every claim with its flags
 * @param agreements guest passes and alliances
 * @param land settlement metadata
 */
public record TownsSnapshot(
    List<Town> towns, List<Claim> claims, Agreements agreements, LandRegistry.Snapshot land) {

  public TownsSnapshot {
    towns = List.copyOf(towns);
    claims = List.copyOf(claims);
  }

  public record Agreements(List<GuestPass> guestPasses, List<TownAlliance> alliances) {
    public Agreements {
      guestPasses = List.copyOf(guestPasses);
      alliances = List.copyOf(alliances);
    }
  }

  public List<GuestPass> guestPasses() {
    return agreements.guestPasses();
  }

  public List<TownAlliance> alliances() {
    return agreements.alliances();
  }

  /** A snapshot with no guest passes or alliances. */
  public TownsSnapshot(List<Town> towns, List<Claim> claims) {
    this(towns, claims, List.of(), List.of());
  }

  public TownsSnapshot(
      List<Town> towns, List<Claim> claims, List<GuestPass> passes, List<TownAlliance> alliances) {
    this(towns, claims, new Agreements(passes, alliances), LandRegistry.Snapshot.EMPTY);
  }
}
