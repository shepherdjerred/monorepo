package com.shepherdjerred.thestorm.creative.domain;

import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * One plot as protection, commands, and the map see it. The catalog is read first and a stored row
 * second. An empty owner that is not staff-held is an empty cell.
 *
 * @param friendsTrusted whether friends of the owner may build here. It is never part of {@code
 *     access}: friendship is looked up when a check runs and is not stored as a role.
 */
public record PlotView(
    PlotId id,
    Optional<UUID> owner,
    String name,
    String description,
    Map<UUID, PlotRole> access,
    boolean staffHeld,
    boolean countsTowardCap,
    Set<PlotFlag> flags,
    PlotSurface surface,
    boolean friendsTrusted) {

  public PlotView {
    access = Map.copyOf(access);
    flags = Set.copyOf(flags);
    Objects.requireNonNull(surface);
  }

  /** A claimed or staff-held plot. Empty cells are neither. */
  public boolean marked() {
    return owner.isPresent() || staffHeld;
  }

  /** The same plot with a different name. Used when the map shows a username in that place. */
  public PlotView withName(String next) {
    return new PlotView(
        id,
        owner,
        next,
        description,
        access,
        staffHeld,
        countsTowardCap,
        flags,
        surface,
        friendsTrusted);
  }
}
