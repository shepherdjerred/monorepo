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
 * @param guestPasses every guest building pass
 * @param alliances every town alliance, pending or active
 */
public record TownsSnapshot(
    List<Town> towns,
    List<Claim> claims,
    List<GuestPass> guestPasses,
    List<TownAlliance> alliances) {

  public TownsSnapshot {
    towns = List.copyOf(towns);
    claims = List.copyOf(claims);
    guestPasses = List.copyOf(guestPasses);
    alliances = List.copyOf(alliances);
  }

  /** A snapshot with no guest passes or alliances. */
  public TownsSnapshot(List<Town> towns, List<Claim> claims) {
    this(towns, claims, List.of(), List.of());
  }
}
